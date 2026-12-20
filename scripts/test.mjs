import { globSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const frontendFiles = globSync("tests/*.test.mjs", { cwd: root, nodir: true }).sort();
if (process.argv.includes("--frontend")) {
  if (!frontendFiles.length) {
    console.log("No frontend test files found, skipping frontend tests.");
  } else {
    run(process.execPath, ["--experimental-strip-types", "--test", ...frontendFiles]);
  }
} else {
  run("python3", ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"]);
  if (!process.argv.includes("--python") && frontendFiles.length) {
    run(process.execPath, ["--experimental-strip-types", "--test", ...frontendFiles]);
  } else if (!process.argv.includes("--python")) {
    console.log("No frontend test files found, skipping frontend tests.");
  }
}
