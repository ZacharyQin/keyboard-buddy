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
