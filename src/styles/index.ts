import { kbTokenStyles } from "./tokens.ts";
import { kbPrimitiveStyles } from "./primitives.ts";
import { kbShellStyles } from "./shell.ts";
import { kbBentoStyles } from "./bento.ts";
import { kbSimOskStyles } from "./sim-osk.ts";
import { kbStudioStyles } from "./studio.ts";
import { kbLayoutUtilityStyles } from "./layout.ts";

export {
  kbTokenStyles,
  kbPrimitiveStyles,
  kbShellStyles,
  kbBentoStyles,
  kbSimOskStyles,
  kbStudioStyles,
  kbLayoutUtilityStyles,
};

export const kbCoreStyles = [
  kbTokenStyles,
  kbPrimitiveStyles,
  kbShellStyles,
  kbBentoStyles,
  kbSimOskStyles,
  kbStudioStyles,
].join("");

export const kbStyles = `${kbCoreStyles}${kbLayoutUtilityStyles}`;
