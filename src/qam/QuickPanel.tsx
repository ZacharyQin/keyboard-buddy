import { ButtonItem, Navigation, PanelSection, PanelSectionRow } from "@decky/ui";
import { MANAGER_ROUTE } from "../pages/ManagerPage";

export function QuickPanel() {
  return (
    <PanelSection title="Keyboard Buddy">
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          onClick={() => {
            Navigation.CloseSideMenus();
            Navigation.Navigate(MANAGER_ROUTE);
          }}
        >
          打开完整管理页
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}
