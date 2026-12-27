import type { MessageKey } from "./locales/en";
import type { ShuangpinSchemeId } from "./types";

export interface ShuangpinKeyCell {
  key: string;
  specialInitial?: "zh" | "ch" | "sh";
  zeroInitialLead?: boolean;
  finals: string[];
}

export interface ShuangpinSchemeSpec {
  id: ShuangpinSchemeId;
  rimeSchemaId: string;
  nameKey: MessageKey;
  shortNameKey: MessageKey;
  descKey: MessageKey;
  usesOZeroInitial: boolean;
  usesSemicolonIng: boolean;
  examples: Array<{ word: string; keys: string }>;
  rows: [ShuangpinKeyCell[], ShuangpinKeyCell[], ShuangpinKeyCell[]];
}

export interface ShuangpinDrillItem {
  id: string;
  phrase: string;
  chars: string[];
  syllables: string[];
}

export interface EncodedShuangpinSyllable {
  /** Primary 2-char lowercase code (uses `;` for MS/Sogou `ing`). */
  primary: string;
  /** Compact 26-key 2-char lowercase alias when different (e.g. `jy` for `j;` in MS/Sogou). */
  compactAlt?: string;
  /** Human-readable uppercase label for drill cards (`UL` or `J;/JY`). */
  display: string;
}

const FINALS_BY_SCHEME: Record<ShuangpinSchemeId, Record<string, string>> = {
  flypy: {
    a: "a", e: "e", i: "i", o: "o", u: "u", v: "v",
    iu: "q", ei: "w", uan: "r", van: "r", ue: "t", ve: "t",
    un: "y", vn: "y", uo: "o", ie: "p", ong: "s", iong: "s",
    ai: "d", en: "f", eng: "g", ang: "h", an: "j",
    ing: "k", uai: "k", iang: "l", uang: "l", ian: "m",
    ou: "z", ia: "x", ua: "x", iao: "n", ao: "c",
    ui: "v", in: "b",
  },
  zrm: {
    a: "a", e: "e", i: "i", o: "o", u: "u", v: "v",
    iu: "q", ia: "w", ua: "w", uan: "r", van: "r", ue: "t", ve: "t",
    ing: "y", uai: "y", uo: "o", un: "p", vn: "p",
    ong: "s", iong: "s", iang: "d", uang: "d", en: "f", eng: "g",
    ang: "h", an: "j", ao: "k", ai: "l", ian: "m",
    ei: "z", ie: "x", iao: "c", ui: "v", ou: "b", in: "n",
  },
  ms: {
    a: "a", e: "e", i: "i", o: "o", u: "u", v: "y",
    iu: "q", ia: "w", ua: "w", uan: "r", van: "r", ue: "t", ve: "t",
    uai: "y", uo: "o", un: "p", vn: "p",
    ong: "s", iong: "s", iang: "d", uang: "d", en: "f", eng: "g",
    ang: "h", an: "j", ao: "k", ai: "l", ian: "m",
    ei: "z", ie: "x", iao: "c", ui: "v", ou: "b", in: "n",
    ing: ";",
  },
  sogou: {
    a: "a", e: "e", i: "i", o: "o", u: "u", v: "y",
    iu: "q", ia: "w", ua: "w", uan: "r", van: "r", ue: "t", ve: "t",
    uai: "y", uo: "o", un: "p", vn: "p",
    ong: "s", iong: "s", iang: "d", uang: "d", en: "f", eng: "g",
    ang: "h", an: "j", ao: "k", ai: "l", ian: "m",
    ei: "z", ie: "x", iao: "c", ui: "v", ou: "b", in: "n",
    ing: ";",
  },
};

const ZERO_INIT_BY_SCHEME: Record<ShuangpinSchemeId, Record<string, string>> = {
  flypy: {
    a: "aa", ai: "ad", an: "aj", ang: "ah", ao: "ac",
    e: "ee", ei: "ew", en: "ef", eng: "eg", er: "er",
    o: "oo", ou: "oz",
  },
  zrm: {
    a: "aa", ai: "al", an: "aj", ang: "ah", ao: "ak",
    e: "ee", ei: "ez", en: "ef", eng: "eg", er: "er",
    o: "oo", ou: "ob",
  },
  ms: {
    a: "oa", ai: "ol", an: "oj", ang: "oh", ao: "ok",
    e: "oe", ei: "oz", en: "of", eng: "og", er: "or",
    o: "oo", ou: "ob",
  },
  sogou: {
    a: "oa", ai: "ol", an: "oj", ang: "oh", ao: "ok",
    e: "oe", ei: "oz", en: "of", eng: "og", er: "or",
    o: "oo", ou: "ob",
  },
};

export function encodeSyllableToShuangpin(
  syllable: string,
  schemeId: ShuangpinSchemeId,
): EncodedShuangpinSyllable {
  const s = syllable.trim().toLowerCase().replace("ü", "v");
  const zMap = ZERO_INIT_BY_SCHEME[schemeId] || ZERO_INIT_BY_SCHEME.flypy;
  if (zMap[s]) {
    const z = zMap[s];
    return { primary: z, display: z.toUpperCase() };
  }
  let ini = s[0] || "";
  let fin = s.slice(1);
  if (s.startsWith("zh")) {
    ini = "v";
    fin = s.slice(2);
  } else if (s.startsWith("ch")) {
    ini = "i";
    fin = s.slice(2);
  } else if (s.startsWith("sh")) {
    ini = "u";
    fin = s.slice(2);
  }
  const fMap = FINALS_BY_SCHEME[schemeId] || FINALS_BY_SCHEME.flypy;
  const fch = fMap[fin] || fin[0] || "";
  const primary = `${ini}${fch}`;
  if (fch === ";") {
    const alt = `${ini}y`;
    return {
      primary,
      compactAlt: alt,
      display: `${primary.toUpperCase()}/${alt.toUpperCase()}`,
    };
  }
  return { primary, display: primary.toUpperCase() };
}

export const SHUANGPIN_DRILLS: readonly ShuangpinDrillItem[] = [
  {
    id: "shuangpin",
    phrase: "双拼输入",
    chars: ["双", "拼", "输", "入"],
    syllables: ["shuang", "pin", "shu", "ru"],
  },
  {
    id: "handheld",
    phrase: "掌机游戏",
    chars: ["掌", "机", "游", "戏"],
    syllables: ["zhang", "ji", "you", "xi"],
  },
  {
    id: "flowing",
    phrase: "行云流水",
    chars: ["行", "云", "流", "水"],
    syllables: ["xing", "yun", "liu", "shui"],
  },
  {
    id: "beijing",
    phrase: "北京欢迎",
    chars: ["北", "京", "欢", "迎"],
    syllables: ["bei", "jing", "huan", "ying"],
  },
  {
    id: "zero_ang",
    phrase: "昂首阔步",
    chars: ["昂", "首", "阔", "步"],
    syllables: ["ang", "shou", "kuo", "bu"],
  },
  {
    id: "retro_ch",
    phrase: "超凡脱俗",
    chars: ["超", "凡", "脱", "俗"],
    syllables: ["chao", "fan", "tuo", "su"],
  },
  {
    id: "autumn",
    phrase: "秋风明月",
    chars: ["秋", "风", "明", "月"],
    syllables: ["qiu", "feng", "ming", "yue"],
  },
  {
    id: "strategy",
    phrase: "攻略通关",
    chars: ["攻", "略", "通", "关"],
    syllables: ["gong", "lve", "tong", "guan"],
  },
];

const FLYPY_ROWS: [ShuangpinKeyCell[], ShuangpinKeyCell[], ShuangpinKeyCell[]] = [
  [
    { key: "Q", finals: ["iu"] },
    { key: "W", finals: ["ei"] },
    { key: "E", finals: ["e"] },
    { key: "R", finals: ["uan"] },
    { key: "T", finals: ["ue", "üe"] },
    { key: "Y", finals: ["un"] },
    { key: "U", specialInitial: "sh", finals: ["u"] },
    { key: "I", specialInitial: "ch", finals: ["i"] },
    { key: "O", finals: ["o", "uo"] },
    { key: "P", finals: ["ie"] },
  ],
  [
    { key: "A", finals: ["a"] },
    { key: "S", finals: ["ong", "iong"] },
    { key: "D", finals: ["ai"] },
    { key: "F", finals: ["en"] },
    { key: "G", finals: ["eng"] },
    { key: "H", finals: ["ang"] },
    { key: "J", finals: ["an"] },
    { key: "K", finals: ["ing", "uai"] },
    { key: "L", finals: ["iang", "uang"] },
  ],
  [
    { key: "Z", finals: ["ou"] },
    { key: "X", finals: ["ia", "ua"] },
    { key: "C", finals: ["ao"] },
    { key: "V", specialInitial: "zh", finals: ["ui", "ü"] },
    { key: "B", finals: ["in"] },
    { key: "N", finals: ["iao"] },
    { key: "M", finals: ["ian"] },
  ],
];

const ZRM_ROWS: [ShuangpinKeyCell[], ShuangpinKeyCell[], ShuangpinKeyCell[]] = [
  [
    { key: "Q", finals: ["iu"] },
    { key: "W", finals: ["ia", "ua"] },
    { key: "E", finals: ["e"] },
    { key: "R", finals: ["uan"] },
    { key: "T", finals: ["ue", "üe"] },
    { key: "Y", finals: ["ing", "uai"] },
    { key: "U", specialInitial: "sh", finals: ["u"] },
    { key: "I", specialInitial: "ch", finals: ["i"] },
    { key: "O", finals: ["o", "uo"] },
    { key: "P", finals: ["un"] },
  ],
  [
    { key: "A", finals: ["a"] },
    { key: "S", finals: ["ong", "iong"] },
    { key: "D", finals: ["iang", "uang"] },
    { key: "F", finals: ["en"] },
    { key: "G", finals: ["eng"] },
    { key: "H", finals: ["ang"] },
    { key: "J", finals: ["an"] },
    { key: "K", finals: ["ao"] },
    { key: "L", finals: ["ai"] },
  ],
  [
    { key: "Z", finals: ["ei"] },
    { key: "X", finals: ["ie"] },
    { key: "C", finals: ["iao"] },
    { key: "V", specialInitial: "zh", finals: ["ui", "ü"] },
    { key: "B", finals: ["ou"] },
    { key: "N", finals: ["in"] },
    { key: "M", finals: ["ian"] },
  ],
];

function makeMsOrSogouRows(msVariant: boolean): [ShuangpinKeyCell[], ShuangpinKeyCell[], ShuangpinKeyCell[]] {
  return [
    [
      { key: "Q", finals: ["iu"] },
      { key: "W", finals: ["ia", "ua"] },
      { key: "E", finals: ["e"] },
      { key: "R", finals: ["uan", "er"] },
      { key: "T", finals: ["ue", "üe"] },
      { key: "Y", finals: ["ü / uai", "ing*"] },
      { key: "U", specialInitial: "sh", finals: ["u"] },
      { key: "I", specialInitial: "ch", finals: ["i"] },
      { key: "O", zeroInitialLead: true, finals: ["o", "uo"] },
      { key: "P", finals: ["un"] },
    ],
    [
      { key: "A", finals: ["a"] },
      { key: "S", finals: ["ong", "iong"] },
      { key: "D", finals: ["iang", "uang"] },
      { key: "F", finals: ["en"] },
      { key: "G", finals: ["eng"] },
      { key: "H", finals: ["ang"] },
      { key: "J", finals: ["an"] },
      { key: "K", finals: ["ao"] },
      { key: "L", finals: ["ai"] },
    ],
    [
      { key: "Z", finals: ["ei"] },
      { key: "X", finals: ["ie"] },
      { key: "C", finals: ["iao"] },
      { key: "V", specialInitial: "zh", finals: msVariant ? ["ui", "üe"] : ["ui"] },
      { key: "B", finals: ["ou"] },
      { key: "N", finals: ["in"] },
      { key: "M", finals: ["ian"] },
    ],
  ];
}

export const SHUANGPIN_SCHEMES: readonly ShuangpinSchemeSpec[] = [
  {
    id: "flypy",
    rimeSchemaId: "double_pinyin_flypy",
    nameKey: "spSchemeFlypy",
    shortNameKey: "spShortFlypy",
    descKey: "spSchemeFlypyDesc",
    usesOZeroInitial: false,
    usesSemicolonIng: false,
    examples: [
      { word: "双拼", keys: "ul pb" },
      { word: "掌机", keys: "vh ji" },
      { word: "昂", keys: "ah" },
    ],
    rows: FLYPY_ROWS,
  },
  {
    id: "zrm",
    rimeSchemaId: "double_pinyin",
    nameKey: "spSchemeZrm",
    shortNameKey: "spShortZrm",
    descKey: "spSchemeZrmDesc",
    usesOZeroInitial: false,
    usesSemicolonIng: false,
    examples: [
      { word: "双拼", keys: "ud pn" },
      { word: "掌机", keys: "vh ji" },
      { word: "昂", keys: "ah" },
    ],
    rows: ZRM_ROWS,
  },
  {
    id: "ms",
    rimeSchemaId: "double_pinyin_mspy",
    nameKey: "spSchemeMs",
    shortNameKey: "spShortMs",
    descKey: "spSchemeMsDesc",
    usesOZeroInitial: true,
    usesSemicolonIng: true,
    examples: [
      { word: "双拼", keys: "ud pn" },
      { word: "北京", keys: "bz j;/jy" },
      { word: "昂", keys: "oh" },
    ],
    rows: makeMsOrSogouRows(true),
  },
  {
    id: "sogou",
    rimeSchemaId: "double_pinyin_sogou",
    nameKey: "spSchemeSogou",
    shortNameKey: "spShortSogou",
    descKey: "spSchemeSogouDesc",
    usesOZeroInitial: true,
    usesSemicolonIng: true,
    examples: [
      { word: "双拼", keys: "ud pn" },
      { word: "北京", keys: "bz j;/jy" },
      { word: "昂", keys: "oh" },
    ],
    rows: makeMsOrSogouRows(false),
  },
];

export function getShuangpinSchemeSpec(id: ShuangpinSchemeId | string | undefined): ShuangpinSchemeSpec {
  return SHUANGPIN_SCHEMES.find((s) => s.id === id) || SHUANGPIN_SCHEMES[0];
}
