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

/**
 * Audited substantive clause signatures for SPDX license identifiers.
 * Every declared simple license (or at least one branch of an OR expression, and ALL branches
 * of an AND expression) must be backed by a primary license document containing the real
 * grant, notice-retention condition, and warranty/liability disclaimer of that license family!
 * Arbitrary 80-char prose, truncated grant-only stubs, or mismatched license texts are rejected.
 */
const SPDX_SUBSTANTIVE_CLAUSE_RULES = {
  "0BSD": {
    minChars: 240,
    patterns: [
      /permission to use, copy, modify, and\/or distribute this software/i,
      /the software is provided "as is"/i,
    ],
  },
  "AFL-2.1": {
    minChars: 4000,
    patterns: [
      /academic free license/i,
      /v\.?\s*2\.1/i,
      /grant of copyright license/i,
      /disclaimer of warranty/i,
    ],
  },
  "Apache-2.0": {
    minChars: 8000,
    patterns: [
      /apache license/i,
      /version 2\.0,\s*january 2004/i,
      /grant of copyright license/i,
      /grant of patent license/i,
      /redistribution/i,
      /disclaimer of warranty/i,
      /limitation of liability/i,
    ],
  },
  "BSD-2-Clause": {
    minChars: 900,
    patterns: [
      /redistribution and use in source and binary forms/i,
      /redistributions of source code must retain the above copyright notice/i,
      /redistributions in binary form must reproduce the above copyright notice/i,
      /this software is provided by/i,
      /in no event shall/i,
    ],
  },
  "BSD-3-Clause": {
    minChars: 1100,
    patterns: [
      /redistribution and use in source and binary forms/i,
      /redistributions of source code must retain the above copyright notice/i,
      /redistributions in binary form must reproduce the above copyright notice/i,
      /neither the name of[\s\S]{1,200}endorse or promote/i,
      /in no event shall/i,
    ],
  },
  "BSL-1.0": {
    minChars: 900,
    patterns: [
      /boost software license\s*-\s*version 1\.0/i,
      /permission is hereby granted, free of charge/i,
      /the software is provided "as is", without warranty of any kind/i,
    ],
  },
  "CC-BY-3.0": {
    minChars: 8000,
    patterns: [/creative commons/i, /attribution 3\.0/i, /license grant/i],
  },
  "CC-BY-4.0": {
    minChars: 10000,
    patterns: [
      /creative commons/i,
      /attribution 4\.0 international/i,
      /section 2\s*[–-]+\s*scope/i,
      /section 3\s*[–-]+\s*license conditions/i,
      /section 5\s*[–-]+\s*disclaimer of warranties and limitation of liability/i,
    ],
  },
  "CC-BY-SA-4.0": {
    minChars: 10000,
    patterns: [
      /creative commons/i,
      /attribution-sharealike 4\.0 international/i,
      /sharealike/i,
      /disclaimer of warranties and limitation of liability/i,
    ],
  },
  "CC0-1.0": {
    minChars: 4000,
    patterns: [/cc0 1\.0 universal/i, /public domain/i, /waiver/i],
  },
  "GPL-2.0-only": {
    minChars: 12000,
    patterns: [/gnu general public license/i, /version 2,\s*june 1991/i, /no warranty/i],
  },
  "GPL-2.0-or-later": {
    minChars: 12000,
    patterns: [/gnu general public license/i, /version 2,\s*june 1991/i, /no warranty/i],
  },
  "GPL-3.0": {
    minChars: 25000,
    patterns: [/gnu general public license/i, /version 3,\s*29 june 2007/i, /disclaimer of warranty/i, /limitation of liability/i],
  },
  "GPL-3.0-only": {
    minChars: 25000,
    patterns: [/gnu general public license/i, /version 3,\s*29 june 2007/i, /disclaimer of warranty/i, /limitation of liability/i],
  },
  "GPL-3.0-or-later": {
    minChars: 25000,
    patterns: [/gnu general public license/i, /version 3,\s*29 june 2007/i, /disclaimer of warranty/i, /limitation of liability/i],
  },
  ISC: {
    minChars: 550,
    patterns: [
      /permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose/i,
      /the above copyright notice and this permission notice appear in all copies/i,
      /the software is provided "as is"/i,
    ],
  },
  "LGPL-2.1": {
    minChars: 20000,
    patterns: [
      /gnu lesser general public license/i,
      /version 2\.1,\s*february 1999/i,
      /terms and conditions for copying, distribution and modification/i,
      /no warranty/i,
    ],
  },
  "LGPL-2.1-only": {
    minChars: 20000,
    patterns: [
      /gnu lesser general public license/i,
      /version 2\.1,\s*february 1999/i,
      /terms and conditions for copying, distribution and modification/i,
      /no warranty/i,
    ],
  },
  "LGPL-2.1-or-later": {
    minChars: 20000,
    patterns: [
      /gnu lesser general public license/i,
      /version 2\.1,\s*february 1999/i,
      /terms and conditions for copying, distribution and modification/i,
      /no warranty/i,
    ],
  },
  "LGPL-3.0": {
    minChars: 5000,
    patterns: [/gnu (?:lesser )?general public license/i, /version 3/i],
  },
  "LGPL-3.0-only": {
    minChars: 5000,
    patterns: [/gnu (?:lesser )?general public license/i, /version 3/i],
  },
  "LGPL-3.0-or-later": {
    minChars: 5000,
    patterns: [/gnu (?:lesser )?general public license/i, /version 3/i],
  },
  MIT: {
    minChars: 850,
    patterns: [
      /permission is hereby granted, free of charge/i,
      /to deal in the software without restriction/i,
      /above copyright notice and this permission notice shall be included in all copies or substantial portions of the software/i,
      /the software is provided "as is", without warranty of any kind/i,
      /out of or in connection with the software/i,
    ],
  },
  "MPL-2.0": {
    minChars: 12000,
    patterns: [/mozilla public license/i, /version 2\.0/i, /disclaimer of warranty/i],
  },
  "Unicode-3.0": {
    minChars: 1200,
    patterns: [/unicode,\s*inc\./i, /permission is hereby granted, free of charge/i, /data files and software are provided "as is"/i],
  },
  "Unicode-DFS-2016": {
    minChars: 1200,
    patterns: [/unicode,\s*inc\./i, /permission is hereby granted, free of charge/i, /data files and software are provided "as is"/i],
  },
  Unlicense: {
    minChars: 900,
    patterns: [
      /this is free and unencumbered software released into the public domain/i,
      /the software is provided "as is", without warranty of any kind/i,
    ],
  },
  Zlib: {
    minChars: 650,
    patterns: [
      /this software is provided 'as-is', without any express or implied warranty/i,
      /this notice may not be removed or altered from any source distribution/i,
    ],
  },
};

/**
 * Explicit allowlist of Rollup compiler/plugin synthetic helper virtual modules (`\0...`)
 * that contain only Rollup's own CommonJS/TypeScript/externalGlobals interop shims and zero
 * unattributed third-party library payload. Any `\0` virtual module NOT matching this allowlist
 * (and not wrapping an existing absolute file path on disk) triggers a hard build error!
 */
const ALLOWED_ROLLUP_SYNTHETIC_HELPER_IDS = new Set([
  "\0commonjsHelpers.js",
  "\0tslib.js",
  "\0rollupPluginBabelHelpers.js",
  "\0plugin-vue:export-helper",
]);
const ALLOWED_ROLLUP_SYNTHETIC_HELPER_PREFIXES = [
  "\0commonjs-dynamic-modules",
  "\0rollup-plugin-external-globals:",
];
const ROLLUP_VIRTUAL_PATH_WRAPPERS = [
  { prefix: "\0", suffix: "?commonjs-es-import" },
  { prefix: "\0", suffix: "?commonjs-exports" },
  { prefix: "\0", suffix: "?commonjs-module" },
  { prefix: "\0", suffix: "?commonjs-proxy" },
  { prefix: "\0", suffix: "?commonjs-Require" },
  { prefix: "\0", suffix: "?commonjs-unknow" },
  { prefix: "\0", suffix: "?commonjs-wrapped" },
  { prefix: "\0commonjs-external:", suffix: "" },
];

const LICENSE_FILE_RE = /^(?:licen[cs]e|copying|notices?|(?:third[_-]party[_-])?notices?)(?:[._-]|$)/i;
const PRIMARY_LICENSE_FILE_RE = /^(?:licen[cs]e|copying)(?:[._-]|$)/i;
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|d\.ts|map|json)$/i;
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

export function parseSpdxExpressionAst(expr, { allowedLicenseRefs = [] } = {}) {
  if (typeof expr !== "string") return null;
  const trimmed = expr.trim();
  if (!trimmed) return null;
  if (/^(?:UNLICENSED|UNKNOWN|NONE|CUSTOM|PROPRIETARY|SEE\s+LICENSE\b)/i.test(trimmed)) {
    return null;
  }

  const tokens = tokenizeSpdx(trimmed);
  if (!tokens || tokens.length === 0) return null;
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
    let left = parseAnd();
    if (!left) return null;
    while (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "OR") {
      pos += 1;
      const right = parseAnd();
      if (!right) return null;
      left = { op: "OR", left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parseTerm();
    if (!left) return null;
    while (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "AND") {
      pos += 1;
      const right = parseTerm();
      if (!right) return null;
      left = { op: "AND", left, right };
    }
    return left;
  }

  function parseTerm() {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos];
    if (tok.type === "LPAREN") {
      pos += 1;
      const inner = parseOr();
      if (!inner) return null;
      if (pos >= tokens.length || tokens[pos].type !== "RPAREN") return null;
      pos += 1;
      return inner;
    }
    if (tok.type !== "WORD" || !isSimpleId(tok.value)) {
      return null;
    }
    pos += 1;
    let exception = null;
    if (pos < tokens.length && tokens[pos].type === "WORD" && tokens[pos].value === "WITH") {
      pos += 1;
      if (pos >= tokens.length || tokens[pos].type !== "WORD") return null;
      const exc = tokens[pos].value;
      if (!RECOGNIZED_SPDX_EXCEPTIONS.has(exc)) return null;
      exception = exc;
      pos += 1;
    }
    return { op: "ID", id: tok.value, exception };
  }

  const ast = parseOr();
  if (!ast || pos !== tokens.length) return null;
  return ast;
}

export function isRecognizedLicenseExpression(expr, { allowedLicenseRefs = [] } = {}) {
  return parseSpdxExpressionAst(expr, { allowedLicenseRefs }) !== null;
}

function docMatchesSubstantiveSpdxId(rawSpdxId, text, customRefRules = {}) {
  const normalizedText = String(text || "").replace(/\s+/g, " ").trim();
  const baseId = rawSpdxId.endsWith("+") ? rawSpdxId.slice(0, -1) : rawSpdxId;
  const rule = customRefRules[rawSpdxId] || customRefRules[baseId] || SPDX_SUBSTANTIVE_CLAUSE_RULES[baseId];
  if (!rule) {
    return false;
  }
  if (normalizedText.length < rule.minChars) {
    return false;
  }
  return rule.patterns.every((re) => re.test(normalizedText));
}

export function verifySubstantiveLicenseDocuments(
  expr,
  docs,
  { allowedLicenseRefs = [], customRefRules = {}, allowCombinedCorpus = false } = {},
) {
  const ast = parseSpdxExpressionAst(expr, { allowedLicenseRefs });
  if (!ast) {
    return { ok: false, reason: `Invalid SPDX expression: ${JSON.stringify(expr)}` };
  }
  const texts = docs.map((d) => String(d?.text || ""));
  if (allowCombinedCorpus && texts.length > 0) {
    texts.push(texts.join("\n\n"));
  }

  function evalNode(node) {
    if (node.op === "ID") {
      const matched = texts.some((txt) => docMatchesSubstantiveSpdxId(node.id, txt, customRefRules));
      return matched
        ? { ok: true }
        : {
            ok: false,
            reason: `License documents lack complete substantive grant/condition/disclaimer clauses for declared SPDX license "${node.id}"`,
          };
    }
    if (node.op === "OR") {
      const l = evalNode(node.left);
      if (l.ok) return l;
      const r = evalNode(node.right);
      if (r.ok) return r;
      return {
        ok: false,
        reason: `${l.reason}; and ${r.reason}`,
      };
    }
    if (node.op === "AND") {
      const l = evalNode(node.left);
      if (!l.ok) return l;
      return evalNode(node.right);
    }
    return { ok: false, reason: "Unknown SPDX AST node" };
  }

  return evalNode(ast);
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
  const normalizedFile = file.replace(/\\/g, "/");
  const insideNodeModules = normalizedFile.includes("/node_modules/");
  let directory = dirname(file);
  while (directory !== dirname(directory)) {
    const baseName = directory.replace(/\\/g, "/").split("/").pop();
    if (insideNodeModules && baseName === "node_modules") {
      throw new Error(
        `Bundled third-party module inside node_modules lacks valid package.json metadata (crossed node_modules boundary): ${file}`,
      );
    }
    const pkgPath = join(directory, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(read(pkgPath));
      const pkgName = typeof pkg.name === "string" ? pkg.name.trim() : "";
      if (pkgName) return directory;
    }
    directory = dirname(directory);
  }
  throw new Error(`No package.json metadata found for bundled module: ${file}`);
}

export function packageEntryFromDir(
  directory,
  group,
  host = false,
  { baseRoot = root, allowedLicenseRefs = [], customRefRules = {} } = {},
) {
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

  const substantiveCheck = verifySubstantiveLicenseDocuments(pkg.license, primaryDocs, {
    allowedLicenseRefs,
    customRefRules,
  });
  if (!substantiveCheck.ok) {
    throw new Error(
      `Bundled third-party package "${pkgName}" failed substantive license text verification: ${substantiveCheck.reason}`,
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
    if (ALLOWED_ROLLUP_SYNTHETIC_HELPER_IDS.has(rawId)) {
      return null;
    }
    if (ALLOWED_ROLLUP_SYNTHETIC_HELPER_PREFIXES.some((pfx) => rawId.startsWith(pfx))) {
      return null;
    }
    for (const { prefix, suffix } of ROLLUP_VIRTUAL_PATH_WRAPPERS) {
      if (rawId.startsWith(prefix) && (!suffix || rawId.endsWith(suffix))) {
        const inner = rawId.slice(prefix.length, suffix ? rawId.length - suffix.length : undefined).split("?")[0];
        if (prefix === "\0commonjs-external:") {
          if (
            inner === "react" ||
            inner === "react-dom" ||
            inner === "react/jsx-runtime" ||
            inner === "@decky/ui" ||
            inner === "@decky/manifest"
          ) {
            return null;
          }
        }
        if (isAbsolute(inner) && existsSync(inner)) {
          return inner;
        }
      }
    }
    throw new Error(
      `Unrecognized or unattributable Rollup virtual module (not in audited synthetic helper allowlist): ${JSON.stringify(rawId)}`,
    );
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
  { projectRoot = root, requireNativeNotices = true, allowedLicenseRefs = [], customRefRules = {} } = {},
) {
  const realProjectRoot = realpathSync(projectRoot);
  const own = metadata(realProjectRoot);
  if (!isRecognizedLicenseExpression(own.license, { allowedLicenseRefs })) {
    throw new Error(`Project package.json has invalid SPDX license: ${JSON.stringify(own.license)}`);
  }

  const discoveredDirs = new Map();
  const normalizedModules = moduleIds.map((id) => String(id));

  for (const id of normalizedModules) {
    const resolvedFile = resolveModuleCandidatePath(id);
    if (!resolvedFile) continue;
    // IMPORTANT: Run packageRoot BEFORE realpathSync on the leaf file when inside node_modules
    // so symlinked node_modules test fixtures STILL stop at their node_modules boundary!
    const candidateForPkg = resolvedFile.replace(/\\/g, "/").includes("/node_modules/")
      ? resolvedFile
      : realpathSync(resolvedFile);
    const pkgDir = realpathSync(packageRoot(candidateForPkg));
    const pkgMeta = metadata(pkgDir);
    const name = String(pkgMeta.name || "").trim();
    if (!name) {
      throw new Error(`Bundled module package.json has empty name: ${pkgDir}`);
    }
    if (pkgDir === realProjectRoot && name === own.name) {
      if (resolvedFile.replace(/\\/g, "/").includes("/node_modules/")) {
        throw new Error(`Third-party module inside node_modules erroneously resolved to project root: ${resolvedFile}`);
      }
      continue;
    }
    if (!discoveredDirs.has(pkgDir)) {
      discoveredDirs.set(pkgDir, { directory: pkgDir, name });
    }
  }

  const projectDocs = [document("LICENSE", read(join(realProjectRoot, "LICENSE"))), retained("REBUILD.txt", realProjectRoot)];
  const ownSubstantive = verifySubstantiveLicenseDocuments(own.license, projectDocs, {
    allowedLicenseRefs,
    customRefRules,
  });
  if (!ownSubstantive.ok) {
    throw new Error(`Project LICENSE failed substantive verification: ${ownSubstantive.reason}`);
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
      documents: projectDocs,
    },
  ];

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
      customRefRules,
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
      const verCounts = new Map();
      for (const { entry } of deduped) {
        const vt = entry.version || "unversioned";
        verCounts.set(vt, (verCounts.get(vt) || 0) + 1);
      }
      const verOrdinals = new Map();
      for (let i = 0; i < deduped.length; i += 1) {
        const { directory, entry } = deduped[i];
        const verTag = entry.version || "unversioned";
        const totalForVer = verCounts.get(verTag) || 1;
        let uniqueId;
        if (totalForVer === 1 && entry.version) {
          uniqueId = `${name}@${verTag}`;
        } else {
          const ord = (verOrdinals.get(verTag) || 0) + 1;
          verOrdinals.set(verTag, ord);
          uniqueId = entry.version ? `${name}@${verTag}#${ord}` : `${name}@variant-${i + 1}`;
        }
        roots.set(uniqueId, directory);
        entries.push({
          ...entry,
          id: uniqueId,
        });
      }
    }
  }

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

  const deckyUiDir = resolve(realProjectRoot, "node_modules/@decky/ui");
  if (!existsSync(join(deckyUiDir, "package.json"))) {
    throw new Error("Host dependency @decky/ui metadata is missing from node_modules/@decky/ui");
  }
  entries.push(
    packageEntryFromDir(deckyUiDir, "host", true, {
      baseRoot: realProjectRoot,
      allowedLicenseRefs,
      customRefRules,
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
      const nativeCheck = verifySubstantiveLicenseDocuments(nativeEntry.license, nativeEntry.documents, {
        allowedLicenseRefs,
        customRefRules,
        allowCombinedCorpus: true,
      });
      if (!nativeCheck.ok) {
        throw new Error(`Native crate "${nativeEntry.id}" failed substantive license verification: ${nativeCheck.reason}`);
      }
    }
    entries.push(...native.entries);
  }

  const seenFinalIds = new Set();
  for (const entry of entries) {
    if (!entry.id || seenFinalIds.has(entry.id)) {
      throw new Error(`Duplicate or empty notice entry ID detected in notices.json: ${JSON.stringify(entry.id)}`);
    }
    seenFinalIds.add(entry.id);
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
