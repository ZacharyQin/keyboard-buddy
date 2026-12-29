import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");
const errors = [];
const fail = (message) => errors.push(message);
const isSemVer = (value) => typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
const nonEmpty = (relative) => {
  const file = join(root, relative);
  if (!existsSync(file) || !readFileSync(file).toString().trim()) fail(`Missing or empty ${relative}`);
};

let pkg;
let plugin;
try { pkg = JSON.parse(read("package.json")); } catch (error) { fail(`Invalid package.json: ${error.message}`); }
try { plugin = JSON.parse(read("plugin.json")); } catch (error) { fail(`Invalid plugin.json: ${error.message}`); }
const version = pkg?.version;
if (!isSemVer(version)) fail(`package.json has invalid SemVer version: ${JSON.stringify(version)}`);
if (pkg?.license !== "BSD-3-Clause") fail(`package.json license must be BSD-3-Clause`);
if (pkg?.repository !== "https://github.com/ZacharyQin/keyboard-buddy") fail(`package.json repository is incorrect`);
if (plugin?.flags?.length !== 0) fail("plugin.json flags must be []");
if (plugin?.version !== version) fail("plugin.json version does not match package.json");

const versionText = existsSync(join(root, "py_modules/keyboard_buddy/version.py")) ? read("py_modules/keyboard_buddy/version.py") : "";
const versionMatch = versionText.match(/__version__\s*=\s*["']([^"']+)["']/);
if (!versionMatch || versionMatch[1] !== version) fail("version.py does not match package.json");

const rustChecks = [
  { file: "backend-rs/Cargo.toml", re: /^version\s*=\s*"([^"]+)"/m, label: "backend-rs/Cargo.toml" },
  { file: "backend-rs/Cargo.lock", re: /name = "keyboard-buddy-core"\nversion = "([^"]+)"/m, label: "backend-rs/Cargo.lock" },
  { file: "backend-rs/src/paths.rs", re: /pub const VERSION:\s*&str\s*=\s*"([^"]+)"/, label: "backend-rs/src/paths.rs" },
];
for (const { file, re, label } of rustChecks) {
  if (!existsSync(join(root, file))) {
    fail(`Missing ${file}`);
    continue;
  }
  const m = read(file).match(re);
  if (!m || m[1] !== version) fail(`${label} version does not match package.json (${version})`);
}
if (existsSync(join(root, "bin/backend.json"))) {
  try {
    const bm = JSON.parse(read("bin/backend.json"));
    if (bm.version !== version) fail(`bin/backend.json version ${bm.version} does not match ${version}`);
  } catch (e) {
    fail(`Invalid bin/backend.json: ${e.message}`);
  }
}


const parseDottedVersion = (value) => {
  if (typeof value !== "string" || !/^\d+\.\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const parts = value.trim().split(".").map((n) => Number.parseInt(n, 10));
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
};
const compareVersionTuples = (a, b) => {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
};
const MAX_ALLOWED_GLIBC = [2, 28, 0];

let manifest;
try { manifest = JSON.parse(read("config/runtime-manifest.json")); } catch (error) { fail(`Invalid runtime-manifest.json: ${error.message}`); }
for (const [arch, artifact] of Object.entries(manifest?.artifacts || {})) {
  if (!/^[0-9a-f]{64}$/i.test(String(artifact?.sha256 || ""))) fail(`Invalid runtime SHA-256 for ${arch}`);
  if (!Number.isInteger(artifact?.size) || artifact.size <= 0) fail(`Runtime size must be positive for ${arch}`);
  if (!artifact?.filename || !artifact?.version) fail(`Runtime artifact is incomplete for ${arch}`);
  if (arch.startsWith("linux-")) {
    const baseVer = parseDottedVersion(artifact?.glibcBaseline);
    const maxReqVer = parseDottedVersion(artifact?.glibcMaxRequired);
    if (!baseVer) {
      fail(`Missing or invalid glibcBaseline for ${arch}: ${JSON.stringify(artifact?.glibcBaseline)}`);
    } else if (compareVersionTuples(baseVer, MAX_ALLOWED_GLIBC) > 0) {
      fail(`Runtime glibcBaseline ${artifact.glibcBaseline} exceeds 2.28 ceiling for ${arch}`);
    }
    if (!maxReqVer) {
      fail(`Missing or invalid glibcMaxRequired for ${arch}: ${JSON.stringify(artifact?.glibcMaxRequired)}`);
    } else if (compareVersionTuples(maxReqVer, MAX_ALLOWED_GLIBC) > 0) {
      fail(`Runtime glibcMaxRequired ${artifact.glibcMaxRequired} exceeds 2.28 ceiling for ${arch}`);
    }
    if (baseVer && maxReqVer && compareVersionTuples(maxReqVer, baseVer) > 0) {
      fail(`Runtime glibcMaxRequired (${artifact.glibcMaxRequired}) exceeds glibcBaseline (${artifact.glibcBaseline}) for ${arch}`);
    }
  }
}
if (!manifest?.artifacts || Object.keys(manifest.artifacts).length === 0) fail("runtime-manifest.json has no artifacts");

let bundlesManifest;
try { bundlesManifest = JSON.parse(read("config/bundles-manifest.json")); } catch (error) { fail(`Invalid bundles-manifest.json: ${error.message}`); }
const bundles = bundlesManifest?.bundles;
if (!bundles || typeof bundles !== "object" || Array.isArray(bundles) || Object.keys(bundles).length === 0) {
  fail("bundles-manifest.json has no bundles");
} else {
  for (const [bundleId, bundle] of Object.entries(bundles)) {
    if (!bundle || typeof bundle !== "object") {
      fail(`Bundle entry is invalid for ${bundleId}`);
      continue;
    }
    if (!/^[0-9a-f]{64}$/i.test(String(bundle.sha256 || ""))) fail(`Invalid bundle SHA-256 for ${bundleId}`);
    if (!Number.isInteger(bundle.size) || bundle.size <= 0) fail(`Bundle size must be positive for ${bundleId}`);
    if (!bundle.filename || !bundle.version || !bundle.license) fail(`Bundle entry is incomplete for ${bundleId}`);
  }
}

try {
  const recommended = JSON.parse(read("config/recommended-repos.json"));
  if (!Array.isArray(recommended.repositories) || recommended.repositories.length === 0) fail("recommended-repos.json has no repositories");
  for (const item of recommended.repositories) {
    if (!item.id || !item.repository || !item.url || !item.kind) fail("recommended-repos.json contains an incomplete repository");
    if (typeof item.license !== "string" || !item.license.trim()) fail(`recommended-repos.json entry ${item.id || "<unknown>"} is missing non-empty license`);
  }
} catch (error) { fail(`Invalid recommended-repos.json: ${error.message}`); }

nonEmpty("LICENSE");
const licensesDir = join(root, "licenses");
if (!existsSync(licensesDir)) fail("Missing licenses directory");
else {
  const files = readdirSync(licensesDir).filter((file) => file.endsWith(".txt"));
  if (!files.length) fail("licenses directory has no .txt files");
  for (const file of files) nonEmpty(`licenses/${file}`);
}

const changelog = read("CHANGELOG.md");
const sectionStart = changelog.split("\n").findIndex((line) => line === `## ${version}` || line.startsWith(`## ${version} `));
if (sectionStart < 0) fail(`CHANGELOG.md has no section for ${version}`);
else {
  const lines = changelog.split("\n");
  const sectionEnd = lines.findIndex((line, index) => index > sectionStart && line.startsWith("## "));
  const section = lines.slice(sectionStart, sectionEnd < 0 ? lines.length : sectionEnd).join("\n");
  if (!/^### English$/m.test(section)) fail("CHANGELOG release section is missing ### English");
  if (!/^### 中文$/m.test(section)) fail("CHANGELOG release section is missing ### 中文");
}

const forbidden = ["Swift" + "Input", ["decky", "-capabilities-sdk"].join("")];
const scanRoots = ["src", "py_modules", "ibus", "config", "main.py", "plugin.json", "package.json", "rollup.config.js", "scripts"];
const filesUnder = (base) => {
  if (!existsSync(base)) return [];
  if (!statSync(base).isDirectory()) return [base];
  const result = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const child = join(base, entry.name);
    if (entry.isDirectory()) result.push(...filesUnder(child));
    else if (entry.isFile()) result.push(child);
  }
  return result;
};
for (const relative of scanRoots) {
  const base = join(root, relative);
  for (const file of filesUnder(base)) {
    try {
      const text = readFileSync(file, "utf8");
      for (const term of forbidden) if (text.includes(term)) fail(`Forbidden integration reference ${term} in ${file.slice(root.length + 1)}`);
    } catch { /* directory traversal handles only regular text files */ }
  }
}

const en = join(root, "src/locales/en.ts");
const zh = join(root, "src/locales/zh-cn.ts");
if (existsSync(en) && existsSync(zh)) {
  const parse = (file) => {
    const map = new Map();
    const text = readFileSync(file, "utf8");
    const start = text.indexOf("{", text.indexOf("="));
    const end = text.lastIndexOf("}");
    const body = start >= 0 && end > start ? text.slice(start + 1, end) : text;
    for (const match of body.matchAll(/(?:["']([^"']+)["']|\b([A-Za-z][A-Za-z0-9_]*))\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
      const key = match[1] || match[2];
      if (key) map.set(key, match[3]);
    }
    return map;
  };
  const enMap = parse(en);
  const zhMap = parse(zh);
  if (!enMap.size) fail("Unable to parse src/locales/en.ts");
  const placeholders = (text) => [...new Set([...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]))].sort().join(",");
  for (const [key, value] of enMap) {
    if (!zhMap.has(key)) fail(`zh-cn locale missing key ${key}`);
    else if (placeholders(value) !== placeholders(zhMap.get(key))) fail(`Locale placeholder mismatch for ${key}`);
  }
  for (const key of zhMap.keys()) if (!enMap.has(key)) fail(`zh-cn locale has extra key ${key}`);
}


// Hardcoded CJK & t(...).slice(...) truncation scan across src/
const cjkAllowList = new Set([
  "src/locales/en.ts",
  "src/locales/zh-cn.ts",
  "src/LocaleSwitcher.tsx",
  "src/shuangpin.ts",
  "src/voice/context-detector.ts",
  "src/appearance/SimulatedOskPreview.tsx",
  "src/oskState.ts",
  "src/pages/SwipePage.tsx",
]);
for (const file of filesUnder(join(root, "src")).filter((f) => /\.(ts|tsx)$/.test(f)).sort()) {
  const rel = file.slice(root.length + 1).replace(/\\/g, "/");
  const raw = readFileSync(file, "utf8");
  const strippedBlock = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => "\n".repeat((m.match(/\n/g) || []).length));
  strippedBlock.split("\n").forEach((line, idx) => {
    const code = line.replace(/\/\/.*$/, "");
    if (!cjkAllowList.has(rel) && /[\u4e00-\u9fff]/.test(code)) {
      fail(`Hardcoded CJK in ${rel}:${idx + 1}: ${line.trim().slice(0, 90)}`);
    }
    if (/\bt\([^)]*\)\.slice\(/.test(code)) {
      fail(`Do not truncate localized text with .slice() in ${rel}:${idx + 1}: ${line.trim().slice(0, 90)}`);
    }
  });
}

// CSS brace balance & accidental CSS nesting static gate across src/styles/*.ts (excluding index.ts)
const TOP_LEVEL_CSS_GROUP_AT_RULE_RE = /^@(?:media|container|keyframes|supports)\b/;
const CONDITIONAL_CSS_GROUP_AT_RULE_RE = /^@(?:media|container|supports)\b/;

const extractCssTemplateLiterals = (rel, raw) => {
  const templates = [];
  let line = 1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\n") {
      line += 1;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      if (i < raw.length && raw[i] === "\n") line += 1;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "*") {
      const commentLine = line;
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        if (raw[i] === "\n") line += 1;
        i += 1;
      }
      if (i >= raw.length) {
        fail(`Unclosed block comment in ${rel}:${commentLine}`);
        break;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < raw.length && raw[i] !== quote) {
        if (raw[i] === "\\") {
          i += 1;
          if (i < raw.length && raw[i] === "\n") line += 1;
        } else if (raw[i] === "\n") {
          line += 1;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "`") {
      const startLine = line;
      let content = "";
      let closed = false;
      i += 1;
      while (i < raw.length) {
        if (raw[i] === "`") {
          closed = true;
          break;
        }
        if (raw[i] === "$" && raw[i + 1] === "{") {
          fail(`Disallowed template interpolation \${...} in CSS style module ${rel}:${line}`);
        }
        if (raw[i] === "\\") {
          content += raw[i];
          i += 1;
          if (i < raw.length) {
            if (raw[i] === "\n") line += 1;
            content += raw[i];
          }
        } else {
          if (raw[i] === "\n") line += 1;
          content += raw[i];
        }
        i += 1;
      }
      if (!closed) {
        fail(`Unclosed CSS template literal in ${rel}:${startLine}`);
      } else {
        templates.push({ content, startLine });
      }
    }
  }
  if (templates.length === 0) {
    fail(`No CSS template literal found in ${rel}`);
  }
  return templates;
};

const validateCssBracesAndNesting = (rel, css, startLine = 1) => {
  let line = startLine;
  let depth = 0;
  const stack = [];
  let headerBuf = "";

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "\n") {
      line += 1;
      headerBuf += " ";
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const commentLine = line;
      let closed = false;
      i += 2;
      while (i < css.length) {
        if (css[i] === "*" && css[i + 1] === "/") {
          closed = true;
          i += 1;
          break;
        }
        if (css[i] === "\n") line += 1;
        i += 1;
      }
      if (!closed) {
        fail(`Unclosed CSS comment in ${rel}:${commentLine}`);
        break;
      }
      headerBuf += " ";
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const quoteLine = line;
      let closed = false;
      i += 1;
      while (i < css.length) {
        if (css[i] === quote) {
          closed = true;
          break;
        }
        if (css[i] === "\\") {
          i += 1;
          if (i < css.length && css[i] === "\n") line += 1;
        } else if (css[i] === "\n") {
          line += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        fail(`Unclosed CSS string literal in ${rel}:${quoteLine}`);
      }
      headerBuf += `${quote}${quote}`;
      continue;
    }
    if (ch === "{") {
      const header = headerBuf.trim().replace(/\s+/g, " ");
      headerBuf = "";
      depth += 1;
      if (depth >= 2) {
        const topAncestor = stack[0];
        const parent = stack[stack.length - 1];
        const topAllowed = Boolean(topAncestor && TOP_LEVEL_CSS_GROUP_AT_RULE_RE.test(topAncestor.header));
        const parentIsConditional = Boolean(parent && CONDITIONAL_CSS_GROUP_AT_RULE_RE.test(parent.header));
        const parentIsKeyframes = Boolean(parent && /^@keyframes\b/.test(parent.header));
        const parentAllowed = parentIsConditional || (parentIsKeyframes && !header.startsWith("@"));
        if (!topAllowed || !parentAllowed) {
          const parentDesc = parent ? `"${parent.header.slice(0, 80)}" (line ${parent.line})` : "<none>";
          fail(
            `Unexpected nested CSS block in ${rel}:${line} at depth ${depth} ("${header.slice(0, 80)}") inside ${parentDesc}; missing "}" or disallowed CSS nesting outside top-level @media/@container/@keyframes/@supports`,
          );
        }
      }
      stack.push({ header, line, depth });
      continue;
    }
    if (ch === "}") {
      headerBuf = "";
      depth -= 1;
      if (depth < 0) {
        fail(`Unmatched closing "}" in ${rel}:${line} (negative CSS brace depth)`);
        depth = 0;
      } else {
        stack.pop();
      }
      continue;
    }
    if (ch === ";") {
      headerBuf = "";
      continue;
    }
    headerBuf += ch;
  }

  if (depth !== 0) {
    const unclosed = stack[stack.length - 1];
    const unclosedDesc = unclosed ? ` (unclosed "${unclosed.header.slice(0, 80)}" at line ${unclosed.line})` : "";
    fail(`Unbalanced CSS braces in ${rel}: final depth ${depth} !== 0${unclosedDesc}`);
  }
};

const stylesDir = join(root, "src/styles");
if (!existsSync(stylesDir)) {
  fail("Missing src/styles directory");
} else {
  const styleFiles = readdirSync(stylesDir)
    .filter((file) => file.endsWith(".ts") && file !== "index.ts")
    .sort();
  if (!styleFiles.length) fail("src/styles has no CSS module .ts files");
  for (const file of styleFiles) {
    const rel = `src/styles/${file}`;
    const raw = read(rel);
    for (const tpl of extractCssTemplateLiterals(rel, raw)) {
      validateCssBracesAndNesting(rel, tpl.content, tpl.startLine);
    }
  }
}

// Required maintenance & release infrastructure files check
for (const reqFile of [
  "scripts/build-release-manifest.py",
  "scripts/test-e2e.mjs",
  "scripts/report-coverage.py",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  "backend-rs/src/ed25519.rs",
  "backend-rs/src/updater.rs",
  "backend-rs/src/diagnostics.rs",
  "backend-rs/src/storage.rs",
]) {
  nonEmpty(reqFile);
}

if (errors.length) {
  console.error(`check-release FAILED (${errors.length} issue${errors.length === 1 ? "" : "s"}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(`check-release PASSED: version=${version}`);
