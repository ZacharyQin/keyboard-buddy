import deckyPlugin from "@decky/rollup";
import { transform } from "esbuild";
import licenseNotices from "./scripts/license-notices.mjs";

function minifyBundle() {
  return {
    name: "esbuild-minify",
    async renderChunk(code) {
      const result = await transform(code, {
        loader: "js",
        minify: true,
        legalComments: "none",
        target: "es2020",
      });
      return { code: result.code, map: null };
    },
  };
}

const config = deckyPlugin({ plugins: [licenseNotices(), minifyBundle()] });
config.output = { ...config.output, sourcemap: false };
export default config;
