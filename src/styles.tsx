import { kbCoreStyles, kbStyles } from "./styles/index.ts";

export { kbCoreStyles, kbStyles };

export function KeyboardBuddyStyles() {
  return <style data-keyboard-buddy-styles="1">{kbStyles}</style>;
}
