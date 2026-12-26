---- MODULE OskViewportLayout ----
EXTENDS Naturals

\* Formal specification of Keyboard Buddy's two mutually exclusive keyboard-viewport interaction regimes
\* on Steam Deck (Gamescope + CEF where GetWindowDetails().bUnderlaySupported = FALSE):
\*   1. "docked"   (Stock Full-Width 100% Docked Keyboard, floating = FALSE or engine disabled):
\*      Underlying active surface (Main Window /chat, /library, or QAM / QAM Friends Chat) MUST lift/shrink upward.
\*   2. "floating" (Narrow / Partial-Width Floating Keyboard, floating = TRUE):
\*      Underlying surface MUST NEVER lift or shrink (0px lift); keyboard floats purely on top via
\*      SetWindowStackingOrder(1) + disjoint CCW clip-path aperture + app-region: pass-through.

VARIABLES
  regime,             \* "docked" | "floating"
  surface,            \* "main_page" | "qam_narrow" | "qam_friends"
  oskOpen,            \* TRUE | FALSE
  oskOwner,           \* "none" | "main" | "qam"
  imeOpen,            \* TRUE | FALSE (.Row_IME candidate bar mounted)
  dragging,           \* TRUE | FALSE (.kb-osk-dragbar active drag)
  vkmModal,           \* SteamUI VirtualKeyboardManager.m_bIsVirtualKeyboardModal
  mainPageLifted,     \* TRUE when #MainNavMenu-Rest flex dock compresses main page by 239px
  qamBoundsMode,      \* "closed" | "full_454" | "shrunk_docked"
  qamCssLiftPx,       \* CSS translateY lift inside QuickAccess_uid2 (must ALWAYS be 0)
  qamStackingOrder,   \* 1 (Top) | 2 (Underlay - forbidden on Steam Deck!)
  qamApertureActive,  \* TRUE when clip-path transparent hole is active on QuickAccess_uid2
  qamPassthroughMode  \* "none" | "silhouette" | "full_viewport_drag"

vars == <<
  regime, surface, oskOpen, oskOwner, imeOpen, dragging,
  vkmModal, mainPageLifted, qamBoundsMode, qamCssLiftPx,
  qamStackingOrder, qamApertureActive, qamPassthroughMode
>>

IsQamOpen(surf) == surf \in {"qam_narrow", "qam_friends"}

\* Pure deterministic reconciliation law implemented by OskAppearanceController
Reconcile(nextRegime, nextSurface, nextOskOpen, nextOwner, nextIme, nextDrag) ==
  LET qamOpen == IsQamOpen(nextSurface)
      effOpen == nextOskOpen /\ nextOwner /= "none"
      effDrag == effOpen /\ nextRegime = "floating" /\ nextDrag
      effModal == (nextRegime = "floating")
      kbInQam == effOpen /\ qamOpen /\ nextOwner = "qam"
  IN /\ regime' = nextRegime
     /\ surface' = nextSurface
     /\ oskOpen' = effOpen
     /\ oskOwner' = IF effOpen THEN nextOwner ELSE "none"
     /\ imeOpen' = (effOpen /\ nextIme)
     /\ dragging' = effDrag
     /\ vkmModal' = IF effOpen THEN effModal ELSE FALSE
     \* Main window flex container shrinks/lifts ONLY when keyboard is open and NOT modal (docked full-width)
     /\ mainPageLifted' = (effOpen /\ ~effModal)
     \* QAM BrowserView bounds: full 454px in floating mode (or when OSK closed), shrunk (255px/227px) in docked mode with OSK open
     /\ qamBoundsMode' =
          IF ~qamOpen THEN "closed"
          ELSE IF nextRegime = "floating" \/ ~effOpen THEN "full_454"
          ELSE "shrunk_docked"
     \* Never translate .BasicUI inside QAM: floating floats purely over stationary page; docked uses native shrunk_docked bounds
     /\ qamCssLiftPx' = 0
     \* Never use SetWindowStackingOrder(2) on Steam Deck (bUnderlaySupported = FALSE)
     /\ qamStackingOrder' = 1
     \* Aperture + pass-through active ONLY when floating keyboard is owned/shown over open QAM
     /\ qamApertureActive' = (nextRegime = "floating" /\ kbInQam)
     /\ qamPassthroughMode' =
          IF ~(nextRegime = "floating" /\ kbInQam) THEN "none"
          ELSE IF effDrag THEN "full_viewport_drag"
          ELSE "silhouette"

Init ==
  /\ regime \in {"docked", "floating"}
  /\ surface = "main_page"
  /\ oskOpen = FALSE
  /\ oskOwner = "none"
  /\ imeOpen = FALSE
  /\ dragging = FALSE
  /\ vkmModal = FALSE
  /\ mainPageLifted = FALSE
  /\ qamBoundsMode = "closed"
  /\ qamCssLiftPx = 0
  /\ qamStackingOrder = 1
  /\ qamApertureActive = FALSE
  /\ qamPassthroughMode = "none"

\* User opens keyboard from an input on the main window (e.g. Main Window Friends & Chat /chat, Library Search, Store)
OpenKeyboardOnMain ==
  /\ surface = "main_page"
  /\ Reconcile(regime, "main_page", TRUE, "main", imeOpen, FALSE)

OpenQamNarrow ==
  /\ surface /= "qam_narrow"
  /\ Reconcile(regime, "qam_narrow", oskOpen /\ oskOwner = "qam", IF oskOpen /\ oskOwner = "qam" THEN "qam" ELSE "none", imeOpen, FALSE)

OpenQamFriends ==
  /\ surface /= "qam_friends"
  /\ Reconcile(regime, "qam_friends", oskOpen /\ oskOwner = "qam", IF oskOpen /\ oskOwner = "qam" THEN "qam" ELSE "none", imeOpen, FALSE)



\* User taps Friends Chat textarea or QAM input to open virtual keyboard inside QAM
OpenKeyboardInQam ==
  /\ IsQamOpen(surface)
  /\ Reconcile(regime, surface, TRUE, "qam", FALSE, FALSE)

\* Pinyin .Row_IME candidate bar mounts or unmounts during typing
ToggleImeCandidates ==
  /\ oskOpen
  /\ Reconcile(regime, surface, TRUE, oskOwner, ~imeOpen, dragging)

\* User grabs .kb-osk-dragbar in floating mode to reposition keyboard
BeginDragFloatingKeyboard ==
  /\ oskOpen
  /\ regime = "floating"
  /\ ~dragging
  /\ Reconcile(regime, surface, TRUE, oskOwner, imeOpen, TRUE)

\* User releases .kb-osk-dragbar after dragging (or quick tap within deadzone)
EndDragFloatingKeyboard ==
  /\ dragging
  /\ Reconcile(regime, surface, oskOpen, oskOwner, imeOpen, FALSE)

SwitchToFloating ==
  /\ regime = "docked"
  /\ Reconcile("floating", surface, oskOpen, oskOwner, imeOpen, FALSE)

SwitchToDocked ==
  /\ regime = "floating"
  /\ Reconcile("docked", surface, oskOpen, oskOwner, imeOpen, FALSE)

\* User dismisses virtual keyboard
CloseKeyboard ==
  /\ oskOpen
  /\ Reconcile(regime, surface, FALSE, "none", FALSE, FALSE)

\* User closes QAM back to Main Window
CloseQam ==
  /\ IsQamOpen(surface)
  /\ Reconcile(regime, "main_page", FALSE, "none", FALSE, FALSE)

Next ==
  \/ OpenKeyboardOnMain
  \/ OpenQamNarrow
  \/ OpenQamFriends
  \/ OpenKeyboardInQam
  \/ ToggleImeCandidates
  \/ BeginDragFloatingKeyboard
  \/ EndDragFloatingKeyboard
  \/ SwitchToFloating
  \/ SwitchToDocked
  \/ CloseKeyboard
  \/ CloseQam

\* INVARIANT 1: Narrow / partial-width floating keyboard NEVER lifts or compresses any underlying page or Friends Chat!
FloatingNeverLiftsPage ==
  (regime = "floating") =>
    (/\ ~mainPageLifted
     /\ qamCssLiftPx = 0
     /\ (IsQamOpen(surface) => qamBoundsMode = "full_454"))

\* INVARIANT 2: Stock full-width docked keyboard ALWAYS lifts/shrinks the active surface so bottom inputs stay visible!
DockedFullWidthAlwaysLiftsActiveSurface ==
  (regime = "docked" /\ oskOpen) =>
    (/\ ~vkmModal
     /\ mainPageLifted
     /\ (IsQamOpen(surface) => qamBoundsMode = "shrunk_docked"))

\* INVARIANT 3: QAM BrowserView NEVER enters Underlay (order 2), preventing Friends Chat from disappearing on Steam Deck!
QamNeverHiddenInUnderlay ==
  qamStackingOrder = 1

\* INVARIANT 4: Floating keyboard over QAM / Friends Chat ALWAYS has active transparent aperture & click/drag pass-through!
FloatingOverQamAlwaysUncoveredAndClickable ==
  (regime = "floating" /\ IsQamOpen(surface) /\ oskOpen /\ oskOwner = "qam") =>
    (/\ qamApertureActive
     /\ qamPassthroughMode = (IF dragging THEN "full_viewport_drag" ELSE "silhouette"))

\* INVARIANT 5: Zero aperture hole or pass-through residue when keyboard is closed, QAM is closed, or in docked mode!
NoResidualApertureOrBlockingWhenInactive ==
  (~(regime = "floating" /\ IsQamOpen(surface) /\ oskOpen /\ oskOwner = "qam")) =>
    (/\ ~qamApertureActive
     /\ qamPassthroughMode = "none")

\* INVARIANT 6: Hot-switching regime never leaves stale modal flag in docked mode or stale shrunk bounds in floating mode!
ModeHotSwitchBoundsConsistent ==
  /\ ((regime = "docked" /\ oskOpen) => ~vkmModal)
  /\ ((regime = "floating" /\ oskOpen) => vkmModal)
  /\ ((~IsQamOpen(surface)) => qamBoundsMode = "closed")

====
