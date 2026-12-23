import { getState } from "./backend";
import { definePlugin, routerHook } from "@decky/api";
import { staticClasses } from "@decky/ui";
import { FaKeyboard } from "react-icons/fa";
import { QuickPanel } from "./qam/QuickPanel";
import { ManagerPage } from "./pages/ManagerPage";
import { MANAGER_ROUTE } from "./navigation";
import { useEffect } from "react";
import { OskAppearanceController, registerAppearanceController } from "./appearance/OskAppearanceController";
import { InputCoordinator, registerInputCoordinator } from "./swipe/InputCoordinator";

function FullPageRoute() {
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>(".kb-fullpage .kb-content");
    if (!scroller) return;
    const onFocus = (event: Event) => { const target = event.target; if (target instanceof HTMLElement && scroller.contains(target)) target.scrollIntoView({ block: "nearest" }); };
    scroller.addEventListener("focusin", onFocus);
    scroller.addEventListener("vgp_onfocus", onFocus);
    return () => { scroller.removeEventListener("focusin", onFocus); scroller.removeEventListener("vgp_onfocus", onFocus); };
  }, []);
  return <ManagerPage />;
}

export default definePlugin(() => {
  const inputCoordinator = new InputCoordinator();
  registerInputCoordinator(inputCoordinator);
  const appearanceController = new OskAppearanceController();
  registerAppearanceController(appearanceController);
  void getState()
    .then((state) => {
      inputCoordinator.setState(state);
      appearanceController.setState(state);
    })
    .catch(() => undefined);
  routerHook.addRoute(MANAGER_ROUTE, () => <FullPageRoute />);
  return { name: "Keyboard Buddy", titleView: <div className={staticClasses.Title}>Keyboard Buddy</div>, icon: <FaKeyboard />, content: <QuickPanel />, onDismount() { registerAppearanceController(undefined); appearanceController.dispose(); registerInputCoordinator(undefined); inputCoordinator.dispose(); routerHook.removeRoute(MANAGER_ROUTE); } };
});
