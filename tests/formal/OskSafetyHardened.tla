---- MODULE OskSafetyHardened ----
EXTENDS Naturals

VARIABLES
  oskOpen,           \* Is SteamOS virtual keyboard currently visible?
  apiStatus,         \* "full" | "partialBreak" (future SteamOS renames an internal method)
  navDisabled,       \* Did Keyboard Buddy disable stock SteamOS NavTree?
  bridgeActive,      \* Is Keyboard Buddy's passive click/key bridge active?
  fuseTripped,       \* Did the runtime safety fuse trip after an unexpected SteamUI error?
  dispatchMode,      \* "stock" | "kb_active" | "kb_under_ext" | "kb_bypass_under_ext" | "clobbered_ext"
  wrapperDepth,      \* Number of Keyboard Buddy wrappers installed on Dispatch
  hidrawOpen,        \* Is /dev/hidraw2 currently held open by Keyboard Buddy?
  softHeld,          \* Is L2/R2 half-pull Schmitt trigger currently active?
  logicalDown        \* Is logical TRIGGER_LEFT/RIGHT currently pressed?

vars == <<oskOpen, apiStatus, navDisabled, bridgeActive, fuseTripped, dispatchMode, wrapperDepth, hidrawOpen, softHeld, logicalDown>>

CanTakeOverPassive ==
  /\ apiStatus = "full"
  /\ ~fuseTripped

NextDispatchOnEnable(mode, depth) ==
  IF mode = "stock" THEN <<"kb_active", 1>>
  ELSE IF mode = "kb_bypass_under_ext" THEN <<"kb_under_ext", depth>>
  ELSE <<mode, depth>>

NextDispatchOnDisable(mode, depth) ==
  IF mode = "kb_active" THEN <<"stock", 0>>
  ELSE IF mode = "kb_under_ext" THEN <<"kb_bypass_under_ext", depth>>
  ELSE <<mode, depth>>

Init ==
  /\ oskOpen = FALSE
  /\ apiStatus \in {"full", "partialBreak"}
  /\ navDisabled = FALSE
  /\ bridgeActive = FALSE
  /\ fuseTripped = FALSE
  /\ dispatchMode = "stock"
  /\ wrapperDepth = 0
  /\ hidrawOpen = FALSE
  /\ softHeld = FALSE
  /\ logicalDown = FALSE

\* User opens virtual keyboard (or plugin reconciles while open):
\* Atomic capability pre-check refuses to disable NavTree if ANY required SteamUI method is missing or fuse tripped.
OpenOrReconcileKeyboard ==
  /\ oskOpen' = TRUE
  /\ IF CanTakeOverPassive
     THEN /\ navDisabled' = TRUE
          /\ bridgeActive' = TRUE
          /\ LET pair == NextDispatchOnEnable(dispatchMode, wrapperDepth)
             IN /\ dispatchMode' = pair[1]
                /\ wrapperDepth' = pair[2]
          /\ hidrawOpen' = TRUE
     ELSE /\ navDisabled' = FALSE
          /\ bridgeActive' = FALSE
          /\ LET pair == NextDispatchOnDisable(dispatchMode, wrapperDepth)
             IN /\ dispatchMode' = pair[1]
                /\ wrapperDepth' = pair[2]
          /\ hidrawOpen' = FALSE
          /\ softHeld' = FALSE
          /\ logicalDown' = FALSE
  /\ IF CanTakeOverPassive THEN UNCHANGED <<softHeld, logicalDown>> ELSE TRUE
  /\ UNCHANGED <<apiStatus, fuseTripped>>

\* Another Decky plugin (e.g. Better Keyboard / VaporType) wraps Dispatch on top of ours
ExternalPluginWraps ==
  /\ dispatchMode = "kb_active"
  /\ dispatchMode' = "kb_under_ext"
  /\ UNCHANGED <<oskOpen, apiStatus, navDisabled, bridgeActive, fuseTripped, wrapperDepth, hidrawOpen, softHeld, logicalDown>>

\* User half-pulls L2/R2 while touching trackpad
HalfPullPress ==
  /\ oskOpen
  /\ hidrawOpen
  /\ ~softHeld
  /\ softHeld' = TRUE
  /\ logicalDown' = TRUE
  /\ UNCHANGED <<oskOpen, apiStatus, navDisabled, bridgeActive, fuseTripped, dispatchMode, wrapperDepth, hidrawOpen>>

\* User releases half-pull L2/R2
HalfPullRelease ==
  /\ softHeld
  /\ softHeld' = FALSE
  /\ logicalDown' = FALSE
  /\ UNCHANGED <<oskOpen, apiStatus, navDisabled, bridgeActive, fuseTripped, dispatchMode, wrapperDepth, hidrawOpen>>

\* Hidraw USB suspend/disconnect or user disables half-pull (>=92%) mid-hold: must release cleanly without stuck key!
HidrawFaultOrBypassMidHold ==
  /\ hidrawOpen
  /\ hidrawOpen' = FALSE
  /\ softHeld' = FALSE
  /\ logicalDown' = FALSE
  /\ UNCHANGED <<oskOpen, apiStatus, navDisabled, bridgeActive, fuseTripped, dispatchMode, wrapperDepth>>

\* Unexpected SteamUI internal exception inside our hook on a future SteamOS build:
\* Trips safety fuse and atomically restores stock NavTree & pass-through in the SAME step!
RuntimeHookExceptionTripsFuse ==
  /\ oskOpen
  /\ bridgeActive
  /\ fuseTripped' = TRUE
  /\ navDisabled' = FALSE
  /\ bridgeActive' = FALSE
  /\ hidrawOpen' = FALSE
  /\ softHeld' = FALSE
  /\ logicalDown' = FALSE
  /\ LET pair == NextDispatchOnDisable(dispatchMode, wrapperDepth)
     IN /\ dispatchMode' = pair[1]
        /\ wrapperDepth' = pair[2]
  /\ UNCHANGED <<oskOpen, apiStatus>>

\* Keyboard closes or plugin unloads: releases all hooks/leases without clobbering external plugins!
CloseOrUnloadPlugin ==
  /\ oskOpen
  /\ oskOpen' = FALSE
  /\ navDisabled' = FALSE
  /\ bridgeActive' = FALSE
  /\ hidrawOpen' = FALSE
  /\ softHeld' = FALSE
  /\ logicalDown' = FALSE
  /\ LET pair == NextDispatchOnDisable(dispatchMode, wrapperDepth)
     IN /\ dispatchMode' = pair[1]
        /\ wrapperDepth' = pair[2]
  /\ UNCHANGED <<apiStatus, fuseTripped>>

\* SteamOS hot-updates / switches API surface while keyboard is closed
SteamOsVersionChangeWhileClosed ==
  /\ ~oskOpen
  /\ apiStatus' \in {"full", "partialBreak"}
  /\ fuseTripped' = FALSE
  /\ UNCHANGED <<oskOpen, navDisabled, bridgeActive, dispatchMode, wrapperDepth, hidrawOpen, softHeld, logicalDown>>

Next ==
  \/ OpenOrReconcileKeyboard
  \/ ExternalPluginWraps
  \/ HalfPullPress
  \/ HalfPullRelease
  \/ HidrawFaultOrBypassMidHold
  \/ RuntimeHookExceptionTripsFuse
  \/ CloseOrUnloadPlugin
  \/ SteamOsVersionChangeWhileClosed

\* INVARIANT 1: Never leave the user's Steam Deck keyboard unclickable/deadlocked!
KeyboardAlwaysOperable ==
  oskOpen => (~navDisabled \/ (bridgeActive /\ ~fuseTripped))

\* INVARIANT 2: Never amputate another Decky plugin's wrapper on teardown/disable!
CrossPluginChainIntact ==
  dispatchMode /= "clobbered_ext"

\* INVARIANT 3: Never stack multiple wrappers on SteamUI's Dispatch across repeated reconciles!
SingleLayerIdempotence ==
  wrapperDepth <= 1

\* INVARIANT 4: Zero stuck trigger key when hardware half-pull is not held!
TriggerNeverStuck ==
  (~softHeld) => (~logicalDown)

\* INVARIANT 5: Zero host residue / leaked hidraw FD when keyboard is closed!
CleanStockRestoreWhenClosed ==
  (~oskOpen) => (~navDisabled /\ ~bridgeActive /\ ~hidrawOpen /\ ~softHeld /\ ~logicalDown)

====
