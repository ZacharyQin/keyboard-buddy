import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");
const document = (title, text) => ({ title, text: text.trim() });
const retained = (name) => document(name, read(`licenses/${name}`));

function packageInfo(name) {
  const directory = join(root, "node_modules", ...name.split("/"));
  const file = join(directory, "package.json");
  if (!existsSync(file)) return null;
  try {
    return { directory, package: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return null;
  }
}

function packageEntry(name) {
  const found = packageInfo(name);
  if (!found) return null;
  const { directory, package: pkg } = found;
  const files = readdirSync(directory).filter((file) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(file)).sort();
  const docs = files.map((file) => document(file, readFileSync(join(directory, file), "utf8")));
  if (name === "react-icons") docs.splice(0, docs.length, retained("React-Icons-MIT.txt"));
  if (!docs.length) return null;
  const repository = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  return {
    id: name,
    name,
    version: pkg.version ?? null,
    group: name.startsWith("@decky/") ? "decky" : "bundled",
    host: name === "@decky/ui",
    license: typeof pkg.license === "string" ? pkg.license : "MIT",
    source: repository || pkg.homepage || `https://www.npmjs.com/package/${name}`,
    attribution: typeof pkg.author === "string" ? pkg.author : pkg.author?.name || "",
    documents: docs,
  };
}

export function createNotices() {
  const metadata = JSON.parse(read("package.json"));
  const entries = [{
    id: "project",
    name: "Keyboard Buddy",
    version: metadata.version,
    group: "project",
    host: false,
    license: metadata.license,
    source: "https://github.com/ZacharyQin/keyboard-buddy",
    attribution: "Copyright (c) 2026, ZacharyQin",
    documents: [document("LICENSE", read("LICENSE")), retained("REBUILD.txt")],
  }];
  const names = [...new Set([
    ...Object.keys(metadata.dependencies || {}),
      ])].sort();
  for (const name of names) {
    let entry = packageEntry(name);
    if (!entry && name === "@decky/api") {
      entry = { id: name, name, version: metadata.dependencies?.[name] || null, group: "decky", host: false,
        license: "MIT", source: "https://github.com/SteamDeckHomebrew/decky-loader", attribution: "SteamDeckHomebrew contributors",
        documents: [retained("Decky-API-MIT.txt"), retained("REBUILD.txt")] };
    }
    if (!entry && name === "react") {
      entry = { id: name, name: "React / JSX runtime", version: metadata.dependencies?.[name] || null, group: "host", host: true,
        license: "MIT", source: "https://github.com/facebook/react", attribution: "Meta Platforms, Inc. and affiliates.",
        documents: [retained("React-MIT.txt")] };
    }
    if (!entry && name === "react-icons") {
      entry = { id: name, name, version: metadata.dependencies?.[name] || null, group: "icons", host: false,
        license: "MIT", source: "https://github.com/react-icons/react-icons", attribution: "React Icons contributors",
        documents: [retained("React-Icons-MIT.txt")] };
    }
    if (entry) entries.push(entry);
  }
  const rustNoticesPath = join(root, "bin", "rust-notices.json");
  if (existsSync(rustNoticesPath)) {
    const native = JSON.parse(readFileSync(rustNoticesPath, "utf8"));
    if (Array.isArray(native.entries)) {
      entries.push(...native.entries);
    }
  }
  return {
    entries,
    sourceArchive: {
      name: `keyboard-buddy-${metadata.version}-sources.zip`,
      url: `https://github.com/ZacharyQin/keyboard-buddy/raw/sources/keyboard-buddy-${metadata.version}-sources.zip`,
    },
  };
}

export default function licenseNotices() {
  return {
    name: "keyboard-buddy-license-notices",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "notices.json", source: `${JSON.stringify(createNotices(), null, 2)}\n` });
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2] ? resolve(process.argv[2]) : join(root, "dist", "notices.json");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(createNotices(), null, 2)}\n`, "utf8");
  console.log(`Wrote ${output}`);
}
