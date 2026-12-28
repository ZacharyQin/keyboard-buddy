import { definePlugin, routerHook } from "@decky/api";
import { staticClasses } from "@decky/ui";
import { useEffect } from "react";
import { FaKeyboard } from "react-icons/fa";
import {
  getAppearanceDiagnosticSnapshot,
  OskAppearanceController,
  registerAppearanceController,
} from "./appearance/OskAppearanceController.ts";
import { SpaceCursorController } from "./cursor/SpaceCursorController.ts";
import {
  installPluginScopedErrorCollector,
  registerFrontendProbeProviders,
} from "./diagnosticsProbe.ts";
import { kbApp } from "./effect/live.ts";
import { closeScopeSync, makeCloseableScope, registerScopeFinalizer } from "./effect/services.ts";
import { LanInputController } from "./lan/LanInputController.ts";
import { MANAGER_ROUTE } from "./navigation.ts";
import { ManagerPage } from "./pages/ManagerPage.tsx";
import { QuickPanel } from "./qam/QuickPanel.tsx";
import {
  getSwipeDiagnosticSnapshot,
  InputCoordinator,
  registerInputCoordinator,
} from "./swipe/InputCoordinator.ts";
import { VoiceController } from "./voice/VoiceController.ts";

function FullPageRoute() {
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>(".kb-fullpage .kb-content");
    if (!scroller) return;
    const onFocus = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLElement && scroller.contains(target)) {
        target.scrollIntoView({ block: "nearest" });
      }
    };
    scroller.addEventListener("focusin", onFocus);
    scroller.addEventListener("vgp_onfocus", onFocus);
    return () => {
      scroller.removeEventListener("focusin", onFocus);
      scroller.removeEventListener("vgp_onfocus", onFocus);
    };
  }, []);
  return <ManagerPage />;
}

export default definePlugin(() => {
  const pluginScope = makeCloseableScope();

  const removeErrCollector = installPluginScopedErrorCollector();
  registerScopeFinalizer(pluginScope, removeErrCollector);

  const inputCoordinator = new InputCoordinator(kbApp);
  registerInputCoordinator(inputCoordinator);
  registerScopeFinalizer(pluginScope, () => {
    registerInputCoordinator(undefined);
    inputCoordinator.dispose();
  });

  const voiceController = new VoiceController(kbApp);
  registerScopeFinalizer(pluginScope, () => {
    voiceController.dispose();
  });

  const spaceCursorController = new SpaceCursorController();
  registerScopeFinalizer(pluginScope, () => {
    spaceCursorController.dispose();
  });

  const lanInputController = new LanInputController(kbApp);
  registerScopeFinalizer(pluginScope, () => {
    lanInputController.dispose();
  });

  const appearanceController = new OskAppearanceController(kbApp);
  registerAppearanceController(appearanceController);
  registerScopeFinalizer(pluginScope, () => {
    registerAppearanceController(undefined);
    appearanceController.dispose();
  });

  registerFrontendProbeProviders({
    getAppearanceSnapshot: getAppearanceDiagnosticSnapshot,
    getSwipeSnapshot: getSwipeDiagnosticSnapshot,
    getSoftTriggerStats: () => kbApp.getSoftTriggerDiagStats(),
  });
  registerScopeFinalizer(pluginScope, () => {
    registerFrontendProbeProviders({});
  });

  const unsubState = kbApp.subscribeEffectiveState((state) => {
    inputCoordinator.setState(state);
    voiceController.setState(state);
    spaceCursorController.setState(state);
    appearanceController.setState(state);
  });
  registerScopeFinalizer(pluginScope, unsubState);

  const unsubLivePatch = kbApp.subscribeLiveAppearancePatch((patch) => {
    appearanceController.applyLivePatch(patch);
  });
  registerScopeFinalizer(pluginScope, unsubLivePatch);

  routerHook.addRoute(MANAGER_ROUTE, () => <FullPageRoute />);
  registerScopeFinalizer(pluginScope, () => {
    routerHook.removeRoute(MANAGER_ROUTE);
  });

  void kbApp.refreshNow();

  return {
    name: "Keyboard Buddy",
    titleView: <div className={staticClasses.Title}>Keyboard Buddy</div>,
    icon: <FaKeyboard />,
    content: <QuickPanel />,
    onDismount() {
      closeScopeSync(pluginScope);
      void kbApp.teardownSoftTrigger();
    },
  };
});
