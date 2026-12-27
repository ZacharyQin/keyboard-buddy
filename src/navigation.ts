import { Navigation } from "@decky/ui";
import { canNavigateExternalWebHost, openExternalWebHost } from "./diagnosticsProbe.ts";
import type { ManagerPageId } from "./types";
import { getView, updateView } from "./viewState";

export const MANAGER_ROUTE = "/keyboard-buddy";

export function openManager(page: ManagerPageId, fromQam = true): void {
  updateView({ page, focus: "content", fromQam });
  Navigation.CloseSideMenus();
  Navigation.Navigate(MANAGER_ROUTE);
}

export function closeManager(): void {
  const fromQam = getView().fromQam;
  updateView({ fromQam: false, focus: "nav" });
  Navigation.NavigateBack();
  if (fromQam) window.setTimeout(() => (Navigation as unknown as { OpenQuickAccessMenu?: (tab: number) => void }).OpenQuickAccessMenu?.(999), 140);
}

export function canNavigateExternalWeb(nav: unknown = Navigation): boolean {
  return canNavigateExternalWebHost(nav);
}

export function openExternalWeb(url: string, nav: unknown = Navigation): boolean {
  return openExternalWebHost(url, nav);
}
