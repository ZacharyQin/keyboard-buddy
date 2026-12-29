import { existsSync, globSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { delimiter, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const env = { ...process.env };
for (const candBin of [
  env.KB_RUSTC ? dirname(env.KB_RUSTC) : "",
  env.CARGO ? dirname(env.CARGO) : "",
  process.env.HOME ? join(process.env.HOME, ".cargo", "bin") : "",
].filter(Boolean)) {
  if (existsSync(join(candBin, "cargo"))) {
    env.PATH = `${candBin}${delimiter}${env.PATH || ""}`;
    break;
  }
}

const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const canCargoOffline = (manifestPath) => {
  if (env.KB_CARGO_OFFLINE === "1") return true;
  if (env.KB_CARGO_OFFLINE === "0") return false;
  if (!existsSync(join(process.env.HOME || "", ".cargo", "registry", "cache"))) return false;
  const probe = spawnSync(
    "cargo",
    ["metadata", "--manifest-path", manifestPath, "--locked", "--offline", "--format-version", "1"],
    { cwd: root, stdio: "ignore", env },
  );
  return probe.status === 0;
};

const runRust = () => {
  const coreOffline = canCargoOffline("backend-rs/Cargo.toml") ? ["--offline"] : [];
  run("cargo", ["test", "--manifest-path", "backend-rs/Cargo.toml", "--locked", ...coreOffline]);

  const voiceManifest = "scripts/build-voice-offline/Cargo.toml";
  if (existsSync(join(root, voiceManifest))) {
    const voiceOffline = canCargoOffline(voiceManifest) ? ["--offline"] : [];
    run("cargo", ["test", "--release", "--manifest-path", voiceManifest, "--locked", ...voiceOffline]);
  }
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
