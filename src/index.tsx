import { definePlugin } from "@decky/api";
import { routerHook } from "@decky/api";
import { staticClasses } from "@decky/ui";
import { FaKeyboard } from "react-icons/fa";
import { QuickPanel } from "./qam/QuickPanel";
import { ManagerPage, MANAGER_ROUTE } from "./pages/ManagerPage";

export default definePlugin(() => {
  routerHook.addRoute(MANAGER_ROUTE, () => <ManagerPage />);
  return {
    name: "Keyboard Buddy",
    titleView: <div className={staticClasses.Title}>Keyboard Buddy</div>,
    icon: <FaKeyboard />,
    content: <QuickPanel />,
    onDismount() {
      routerHook.removeRoute(MANAGER_ROUTE);
    },
  };
});
