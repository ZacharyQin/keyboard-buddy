import deckyPlugin from "@decky/rollup";
import licenseNotices from "./scripts/license-notices.mjs";

const config = deckyPlugin({ plugins: [licenseNotices()] });
config.output = { ...config.output, sourcemap: false };
export default config;
