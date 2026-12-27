import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(path, "utf8");
const metadata = (dir) => JSON.parse(read(join(dir, "package.json")));

const RECOGNIZED_SPDX_IDS = new Set([
  "0BSD",
  "AFL-2.1",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "CC-BY-SA-4.0",
  "CC0-1.0",
  "GPL-2.0-only",
  "GPL-2.0-or-later",
  "GPL-3.0",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "ISC",
  "LGPL-2.1",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "MIT",
  "MPL-2.0",
  "Python-2.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "Zlib",
]);

const RECOGNIZED_SPDX_EXCEPTIONS = new Set([
  "Autoconf-exception-2.0",
  "Autoconf-exception-3.0",
  "Bison-exception-2.2",
  "Classpath-exception-2.0",
  "Font-exception-2.0",
  "GCC-exception-3.1",
  "LLVM-exception",
  "Swift-exception",
]);

const LICENSE_FILE_RE = /^(?:licen[cs]e|copying|notices?|(?:third[_-]party[_-])?notices?)(?:[._-]|$)/i;
const PRIMARY_LICENSE_FILE_RE = /^(?:licen[cs]e|copying)(?:[._-]|$)/i;
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|d\.ts|map|json)$/i;
const MIN_PRIMARY_LICENSE_CHARS = 80;
const COPYRIGHT_LINE_RE =
  /^\s*(?:(?:\*|\/\/|#)\s*)?Copyright\s+(?:(?:\([cC]\)|©)\s*(?:\d{4}\b[^\n]*|[A-Z][\w .,&'<>@-]+)|\d{4}\b[^\n]*)/;

function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "LPAREN", value: "(" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN", value: ")" });
      i += 1;
      continue;
    }
    const match = expr.slice(i).match(/^[A-Za-z0-9.-]+\+?/);
    if (!match) {
      return null;
    }
    tokens.push({ type: "WORD", value: match[0] });
    i += match[0].length;
  }
  return tokens;
}

/**
 * Strict recursive-descent SPDX license expression validator (SPDX Spec Annex D).
 * Rejects trailing/missing operators (`MIT OR`, `MIT Apache-2.0`), unmatched parens (`(MIT`),
 * non-exception WITH targets (`MIT WITH MIT`), and unapproved `LicenseRef-*` tokens.
 */
export function isRecognizedLicenseExpression(expr, { allowedLicenseRefs = [] } = {}) {
  if (typeof expr !== "string") return false;
  const trimmed = expr.trim();
  if (!trimmed) return false;
  if (/^(?:UNLICENSED|UNKNOWN|NONE|CUSTOM|PROPRIETARY|SEE\s+LICENSE\b)/i.test(trimmed)) {
    return false;
  }

  const tokens = tokenizeSpdx(trimmed);
  if (!tokens || tokens.length === 0) return false;
  const allowedRefs = new Set(allowedLicenseRefs);
  let pos = 0;

  const isSimpleId = (id) => {
    if (id === "AND" || id === "OR" || id === "WITH") return false;
    if (RECOGNIZED_SPDX_IDS.has(id)) return true;
    if (id.endsWith("+") && RECOGNIZED_SPDX_IDS.has(id.slice(0, -1))) return true;
    if (/^LicenseRef-[A-Za-z0-9.-]+$/.test(id) && allowedRefs.has(id)) return true;
    return false;
  };

  function parseOr() {
    if (!parseAnd()) return false;
    while (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "OR") {
      pos += 1;
      if (!parseAnd()) return false;
    }
    return true;
  }

  function parseAnd() {
    if (!parseTerm()) return false;
    while (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "AND") {
      pos += 1;
      if (!parseTerm()) return false;
    }
    return true;
  }

  function parseTerm() {
    if (pos >= tokens.length) return false;
    const tok = tokens[pos];
    if (tok.type === "LPAREN") {
      pos += 1;
      if (!parseOr()) return false;
      if (pos >= tokens.length || tokens[pos].type !== "RPAREN") return false;
      pos += 1;
      return true;
    }
    if (tok.type !== "WORD" || !isSimpleId(tok.value)) {
      return false;
    }
    pos += 1;
    if (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "WITH") {
      pos += 1;
      if (pos >= tokens.length || tokens[pos].type !== "WORD") return false;
      const exc = tokens[pos].value;
      if (!RECOGNIZED_SPDX_EXCEPTIONS.has(exc)) return false;
      pos += 1;
    }
    return true;
  }

  return parseOr() && pos === tokens.length;
}

export function normalizeSourceUrl(rawUrl, fallbackPkgName = "") {
  const raw = String(rawUrl || "").trim() || (fallbackPkgName ? `https://www.npmjs.com/package/${fallbackPkgName}` : "");
  return raw
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^(?:ssh:\/\/)?git@([^/:]+)[:/]/, "https://$1/")
    .replace(/\.git(?:#.*)?$/, "")
    .replace(/#readme$/i, "");
}

function document(title, text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    throw new Error(`Empty license material: ${title}`);
  }
  return { title, text: trimmed };
}

const retained = (name, baseRoot = root) => document(name, read(join(baseRoot, "licenses", name)));

function extractCopyrightAttribution(docs) {
  const lines = [];
  for (const doc of docs) {
    for (const rawLine of doc.text.split("\n")) {
      const s = rawLine.trim();
      if (s.includes("[") && s.includes("]") && /\[(?:year|yyyy|fullname|name of)/i.test(s)) continue;
      if (COPYRIGHT_LINE_RE.test(rawLine)) {
        const cleaned = s.replace(/^(?:\*|\/\/|#)\s*/, "").trim();
        if (cleaned && !lines.includes(cleaned)) lines.push(cleaned);
      }
    }
  }
  return lines.join("\n");
}

function packageRoot(file) {
  let directory = dirname(file);
  while (directory !== dirname(directory)) {
    const pkgPath = join(directory, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(read(pkgPath));
      if (pkg.name) return directory;
    }
    directory = dirname(directory);
  }
  throw new Error(`No package.json metadata found for bundled module: ${file}`);
}

export function packageEntryFromDir(directory, group, host = false, { baseRoot = root, allowedLicenseRefs = [] } = {}) {
  const pkgPath = join(directory, "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`Missing package.json in ${directory}`);
  }
  const pkg = metadata(directory);
  const pkgName = String(pkg.name || "").trim();
  if (!pkgName) {
    throw new Error(`Missing package name in ${pkgPath}`);
  }
  if (
    typeof pkg.license !== "string" ||
    !isRecognizedLicenseExpression(pkg.license, { allowedLicenseRefs })
  ) {
    throw new Error(
      `Bundled third-party package "${pkgName}" has missing or unrecognized license field: ${JSON.stringify(pkg.license)}`,
    );
  }

  const matchedFiles = readdirSync(directory)
    .filter((name) => LICENSE_FILE_RE.test(name) && !CODE_FILE_RE.test(name))
    .sort((a, b) => {
      const ap = PRIMARY_LICENSE_FILE_RE.test(a) ? 0 : 1;
      const bp = PRIMARY_LICENSE_FILE_RE.test(b) ? 0 : 1;
      return ap - bp || a.localeCompare(b);
    });

  let documents;
  let primaryDocs;
  if (pkgName === "react-icons") {
    const audited = retained("React-Icons-MIT.txt", baseRoot);
    documents = [audited];
    primaryDocs = [audited];
  } else {
    const primaryFiles = matchedFiles.filter((name) => PRIMARY_LICENSE_FILE_RE.test(name));
    if (primaryFiles.length === 0) {
      throw new Error(
        `Bundled third-party package "${pkgName}" is missing a primary LICENSE/COPYING grant document in ${directory}`,
      );
    }
    documents = matchedFiles.map((name) => document(name, read(join(directory, name))));
    primaryDocs = documents.filter((d) => PRIMARY_LICENSE_FILE_RE.test(d.title));
  }

  if (!primaryDocs.some((d) => d.text.length >= MIN_PRIMARY_LICENSE_CHARS)) {
    throw new Error(
      `Bundled third-party package "${pkgName}" primary LICENSE/COPYING text is too short (< ${MIN_PRIMARY_LICENSE_CHARS} chars) to contain a valid license grant`,
    );
  }

  const repository = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  const source = normalizeSourceUrl(repository || pkg.homepage, pkgName);
  const author = (typeof pkg.author === "string" ? pkg.author : pkg.author?.name) || "";
  const copyright = extractCopyrightAttribution(primaryDocs);
  const attribution = pkg.license.trim().startsWith("LGPL")
    ? author || copyright || extractCopyrightAttribution(documents)
    : copyright || extractCopyrightAttribution(documents) || author;
  if (!attribution) {
    throw new Error(`Bundled third-party package "${pkgName}" is missing copyright or author attribution`);
  }

  return {
    id: pkgName,
    name: pkgName,
    version: pkg.version ?? null,
    group,
    host,
    license: pkg.license.trim(),
    source,
    attribution,
    documents,
  };
}

const HANZI_PINYIN_BASE_NOTICE = `Table of General Standard Chinese Characters Pinyin Base (config/dicts/hanzi_pinyin_base.tsv)
=============================================================================================

Upstream Source:
  - Chinese Wiktionary (中文维基词典): https://zh.wiktionary.org/
  - Wikimedia Data Dumps: https://dumps.wikimedia.org/zhwiktionary/
  - Upstream & Adapted Data License: Creative Commons Attribution-ShareAlike 4.0 International (CC-BY-SA-4.0)
    https://creativecommons.org/licenses/by-sa/4.0/

Modifications Made by Keyboard Buddy:
  - Filtered character coverage to the 8,105 characters in the Table of General Standard Chinese Characters (《通用规范汉字表》).
  - Extracted primary single-syllable Mandarin Pinyin readings, normalized tone marks away and converted ü -> v, and grouped characters by syllable into compact two-column TSV rows (syllable<TAB>characters) for offline local Steam library title Pinyin annotation when no Rime dictionary is installed.

Scope Declaration / 适用范围声明:
  - CC-BY-SA-4.0 applies solely to the standalone config/dicts/hanzi_pinyin_base.tsv data table file; Keyboard Buddy plugin code is licensed under BSD-3-Clause.
  - CC-BY-SA-4.0 仅适用于 config/dicts/hanzi_pinyin_base.tsv 这一独立 TSV 数据表文件，插件代码适用 BSD-3-Clause。`;

function resolveModuleCandidatePath(rawId) {
  if (rawId.startsWith("\0")) {
    const stripped = rawId.slice(1).split("?")[0];
    if (isAbsolute(stripped) && existsSync(stripped)) {
      return stripped;
    }
    return null;
  }
  const cleanId = rawId.split("?")[0];
  if (!isAbsolute(cleanId) || !existsSync(cleanId)) {
    throw new Error(`Bundled module cannot be resolved to an attributed file on disk: ${rawId}`);
  }
  return cleanId;
}

function entryContentFingerprint(entry) {
  return JSON.stringify({
    name: entry.name,
    version: entry.version,
    license: entry.license,
    source: entry.source,
    attribution: entry.attribution,
    documents: entry.documents,
  });
}

export function buildNoticesFromModules(
  moduleIds,
  { projectRoot = root, requireNativeNotices = true, allowedLicenseRefs = [] } = {},
) {
  const realProjectRoot = realpathSync(projectRoot);
  const own = metadata(realProjectRoot);
  if (!isRecognizedLicenseExpression(own.license, { allowedLicenseRefs })) {
    throw new Error(`Project package.json has invalid SPDX license: ${JSON.stringify(own.license)}`);
  }

  // Map realpath(packageDirectory) -> { directory, name } so multi-version packages NEVER overwrite each other.
  const discoveredDirs = new Map();
  const normalizedModules = moduleIds.map((id) => String(id));

  for (const id of normalizedModules) {
    const resolvedFile = resolveModuleCandidatePath(id);
    if (!resolvedFile) continue;
    const pkgDir = realpathSync(packageRoot(resolvedFile));
    const pkgMeta = metadata(pkgDir);
    const name = String(pkgMeta.name || "").trim();
    if (!name) {
      throw new Error(`Bundled module package.json has empty name: ${pkgDir}`);
    }
    if (pkgDir === realProjectRoot && name === own.name) {
      continue;
    }
    if (!discoveredDirs.has(pkgDir)) {
      discoveredDirs.set(pkgDir, { directory: pkgDir, name });
    }
  }

  const entries = [
    {
      id: "project",
      name: "Keyboard Buddy",
      version: own.version,
      group: "project",
      host: false,
      license: own.license,
      source: "https://github.com/ZacharyQin/keyboard-buddy",
      attribution: "Copyright (c) 2026, ZacharyQin",
      documents: [document("LICENSE", read(join(realProjectRoot, "LICENSE"))), retained("REBUILD.txt", realProjectRoot)],
    },
  ];

  // Validate EVERY discovered package directory individually before merging identical copies.
  const byNameGroups = new Map();
  const roots = new Map();

  const sortedDiscovered = [...discoveredDirs.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.directory.localeCompare(b.directory),
  );

  for (const { directory, name } of sortedDiscovered) {
    const group = name === "react-icons" ? "icons" : name.startsWith("@decky/") ? "decky" : "bundled";
    const entry = packageEntryFromDir(directory, group, false, {
      baseRoot: realProjectRoot,
      allowedLicenseRefs,
    });
    if (name === "@decky/api") {
      if (entry.version !== "1.1.3") {
        throw new Error(
          `Update pinned @decky/api source and compiler configuration before changing version (${entry.version})`,
        );
      }
      entry.source = "https://github.com/SteamDeckHomebrew/loader-api/tree/d1b7f16070777a0ada939cbacd3606eeba0574f5";
      entry.documents.push(retained("REBUILD.txt", realProjectRoot));
      entry.note = "rebuild";
    } else if (entry.license.includes("LGPL")) {
      throw new Error(`Bundled LGPL library "${name}" requires matching source packaging`);
    }

    if (!byNameGroups.has(name)) {
      byNameGroups.set(name, []);
    }
    byNameGroups.get(name).push({ directory, entry, fp: entryContentFingerprint(entry) });
  }

  for (const [name, items] of [...byNameGroups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const deduped = [];
    const seenFp = new Set();
    for (const item of items) {
      if (!seenFp.has(item.fp)) {
        seenFp.add(item.fp);
        deduped.push(item);
      }
    }
    if (name === "@decky/api" && deduped.length > 1) {
      throw new Error(`Multiple distinct versions of @decky/api bundled: ${deduped.map((d) => d.entry.version).join(", ")}`);
    }
    if (deduped.length === 1) {
      roots.set(name, deduped[0].directory);
      entries.push(deduped[0].entry);
    } else {
      for (let i = 0; i < deduped.length; i += 1) {
        const { directory, entry } = deduped[i];
        const verTag = entry.version || `variant-${i + 1}`;
        const uniqueId = `${name}@${verTag}`;
        roots.set(uniqueId, directory);
        entries.push({
          ...entry,
          id: uniqueId,
        });
      }
    }
  }

  // Check all bundled react-icons/<set>/ subpackages so every icon family is attributed
  const iconSets = new Set();
  for (const id of normalizedModules) {
    const posix = id.replace(/\\/g, "/");
    const m = posix.match(/\/react-icons\/([a-z0-9]+)\//i);
    if (m && m[1].toLowerCase() !== "lib") {
      iconSets.add(m[1].toLowerCase());
    }
  }
  for (const iconSet of [...iconSets].sort()) {
    if (iconSet === "fa") {
      entries.push({
        id: "font-awesome-5",
        name: "Font Awesome Free 5",
        version: "5.15.4-3-gafecf2a",
        group: "icons",
        host: false,
        license: "CC-BY-4.0",
        source: "https://github.com/FortAwesome/Font-Awesome/tree/afecf2a",
        attribution: "Fonticons, Inc.",
        documents: [retained("Font-Awesome-5.txt", realProjectRoot), retained("CC-BY-4.0.txt", realProjectRoot)],
      });
    } else {
      throw new Error(`Bundled react-icons/${iconSet} lacks an explicit upstream icon-set license entry`);
    }
  }

  // Explicitly inject host-provided runtime dependencies (React & @decky/ui)
  const deckyUiDir = resolve(realProjectRoot, "node_modules/@decky/ui");
  if (!existsSync(join(deckyUiDir, "package.json"))) {
    throw new Error("Host dependency @decky/ui metadata is missing from node_modules/@decky/ui");
  }
  entries.push(
    packageEntryFromDir(deckyUiDir, "host", true, {
      baseRoot: realProjectRoot,
      allowedLicenseRefs,
    }),
  );

  const reactPkgPath = resolve(realProjectRoot, "node_modules/react/package.json");
  const reactVersion = existsSync(reactPkgPath) ? JSON.parse(read(reactPkgPath)).version ?? null : null;
  entries.push({
    id: "react",
    name: "React / JSX runtime",
    version: reactVersion,
    group: "host",
    host: true,
    license: "MIT",
    source: "https://github.com/facebook/react",
    attribution: "Copyright (c) Meta Platforms, Inc. and affiliates.",
    documents: [retained("React-MIT.txt", realProjectRoot)],
  });

  // Built-in standalone CC-BY-SA-4.0 TSV data asset
  if (!existsSync(join(realProjectRoot, "config/dicts/hanzi_pinyin_base.tsv"))) {
    throw new Error("Missing built-in config/dicts/hanzi_pinyin_base.tsv");
  }
  entries.push({
    id: "hanzi-pinyin-base",
    name: "Hanzi Pinyin Base Table (hanzi_pinyin_base.tsv)",
    version: "8105-wiktionary-r1",
    group: "data",
    host: false,
    license: "CC-BY-SA-4.0",
    source: "https://zh.wiktionary.org/",
    attribution: "Chinese Wiktionary contributors (Wikimedia Foundation)",
    documents: [
      document("hanzi_pinyin_base-NOTICE.txt", HANZI_PINYIN_BASE_NOTICE),
      retained("CC-BY-SA-4.0.txt", realProjectRoot),
    ],
  });

  // Native Rust/C11 core notices
  const rustNoticesPath = join(realProjectRoot, "bin", "rust-notices.json");
  if (!existsSync(rustNoticesPath)) {
    if (requireNativeNotices) {
      throw new Error("Missing bin/rust-notices.json — run `python3 scripts/backend_build.py` before bundling");
    }
  } else {
    const native = JSON.parse(read(rustNoticesPath));
    if (!Array.isArray(native.entries) || !native.entries.length) {
      throw new Error("bin/rust-notices.json contains no native license entries");
    }
    for (const nativeEntry of native.entries) {
      if (!isRecognizedLicenseExpression(nativeEntry.license, { allowedLicenseRefs })) {
        throw new Error(
          `Native crate "${nativeEntry.id}" has unrecognized SPDX license expression: ${JSON.stringify(nativeEntry.license)}`,
        );
      }
      if (!Array.isArray(nativeEntry.documents) || nativeEntry.documents.length === 0) {
        throw new Error(`Native crate "${nativeEntry.id}" has no license documents`);
      }
    }
    entries.push(...native.entries);
  }

  const sourceName = `keyboard-buddy-${own.version}-sources.zip`;
  return {
    roots,
    payload: {
      entries,
      sourceArchive: {
        name: sourceName,
        url: `https://github.com/ZacharyQin/keyboard-buddy/raw/sources/${sourceName}`,
      },
    },
  };
}

export default function licenseNotices() {
  return {
    name: "keyboard-buddy-license-notices",
    generateBundle(_options, bundle) {
      const modules = Object.values(bundle)
        .filter((item) => item.type === "chunk")
        .flatMap((chunk) =>
          Object.entries(chunk.modules)
            .filter(([, info]) => info.renderedLength > 0)
            .map(([id]) => id),
        );
      const { roots, payload } = buildNoticesFromModules(modules, { requireNativeNotices: true });
      const apiRoot = roots.get("@decky/api");
      if (!apiRoot) {
        throw new Error("Bundled @decky/api module root was not identified in Rollup bundle");
      }
      const sourcesZip = execFileSync("python3", [join(root, "scripts/license-sources.py"), apiRoot], {
        cwd: root,
        maxBuffer: 64 * 1024 * 1024,
      });
      this.emitFile({ type: "asset", fileName: "license-sources.zip", source: sourcesZip });
      this.emitFile({
        type: "asset",
        fileName: "notices.json",
        source: `${JSON.stringify(payload, null, 2)}\n`,
      });
    },
  };
}
