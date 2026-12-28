import { existsSync, globSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { delimiter, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const fallbackRustBin = "/opt/rust-1.89/bin";
const env = { ...process.env };
if (existsSync(join(fallbackRustBin, "cargo"))) {
  env.PATH = `${fallbackRustBin}${delimiter}${env.PATH || ""}`;
}

const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const runRust = () => {
  const offline = existsSync(join(process.env.HOME || "", ".cargo", "registry", "cache")) ? ["--offline"] : [];
  run("cargo", ["test", "--manifest-path", "backend-rs/Cargo.toml", "--locked", ...offline]);
};

const runPython = () => {
  run("python3", ["scripts/backend_build.py", "--if-needed"]);
  run("python3", ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"]);
};

const frontendFiles = globSync("tests/*.test.mjs", { cwd: root, nodir: true }).sort();
if (process.argv.includes("--native")) {
  runRust();
} else if (process.argv.includes("--frontend")) {
  if (!frontendFiles.length) {
    console.log("No frontend test files found, skipping frontend tests.");
  } else {
    run(process.execPath, ["--experimental-strip-types", "--test", ...frontendFiles]);
  }
} else if (process.argv.includes("--python")) {
  runPython();
} else {
  runRust();
  runPython();
  if (frontendFiles.length) {
    run(process.execPath, ["--experimental-strip-types", "--test", ...frontendFiles]);
  }
}
