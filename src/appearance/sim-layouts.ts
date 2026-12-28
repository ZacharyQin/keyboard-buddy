import type { t } from "../i18n.ts";
import type { OskAnchorPreset } from "../types.ts";

export type SimIconKind =
  | "smiley"
  | "globe"
  | "arrow-left"
  | "arrow-right"
  | "dismiss"
  | "backspace"
  | "enter"
  | "shift"
  | "tab"
  | "caps"
  | "paste";

export type CompactSymbolPageId = "123" | "sym2";

export type CompactSymbolActionKind =
  | "literal"
  | "open-123"
  | "page-123"
  | "page-sym2"
  | "close-abc"
  | "backspace"
  | "enter"
  | "space"
  | "arrow-left"
  | "arrow-right"
  | "paste"
  | "dismiss";

export interface SimKeyDef {
  id: string;
  label: string;
  subLabel?: string;
  meta?: boolean;
  accent?: boolean;
  icon?: SimIconKind;
  widthPct?: string;
  grow?: number;
  symAction?: CompactSymbolActionKind;
  symValue?: string;
}

export const SHIFT_SYMBOL_MAP: Record<string, string> = {
  "`": "~",
  "·": "~",
  "1": "!",
  "2": "@",
  "3": "#",
  "4": "$",
  "5": "%",
  "6": "^",
  "7": "&",
  "8": "*",
  "9": "(",
  "0": ")",
  "-": "_",
  "=": "+",
  "[": "{",
  "]": "}",
  "\\": "|",
  "「": "『",
  "」": "』",
  "、": "|",
  ";": ":",
  "'": "\"",
  ",": "<",
  ".": ">",
  "/": "?",
};

function lit(ch: string): SimKeyDef {
  return { id: ch, label: ch, symAction: "literal", symValue: ch };
}

export function buildCompactSymbolRows(page: CompactSymbolPageId, pasteLabel = "Paste"): SimKeyDef[][] {
  const bottomRow: SimKeyDef[] = [
    {
      id: "CompactSymABC",
      label: "ABC",
      meta: true,
      accent: true,
      widthPct: "14%",
      symAction: "close-abc",
    },
    {
      id: "Paste",
      label: pasteLabel,
      meta: true,
      icon: "paste",
      widthPct: "9.5%",
      symAction: "paste",
    },
    {
      id: " ",
      label: "",
      grow: 1,
      symAction: "space",
      symValue: " ",
    },
    {
      id: "Left",
      label: "",
      meta: true,
      icon: "arrow-left",
      widthPct: "9.2%",
      symAction: "arrow-left",
    },
    {
      id: "Right",
      label: "",
      meta: true,
      icon: "arrow-right",
      widthPct: "9.2%",
      symAction: "arrow-right",
    },
    {
      id: "Close",
      label: "",
      meta: true,
      icon: "dismiss",
      widthPct: "9.2%",
      symAction: "dismiss",
    },
  ];

  if (page === "sym2") {
    // Layer 2 (#+=): 38 extended symbols with ZERO overlap against Layer 1 (?123)
    return [
      [
        lit("{"), lit("}"), lit("<"), lit(">"), lit("\u300a"),
        lit("\u300b"), lit("\u3010"), lit("\u3011"), lit("\u300c"), lit("\u300d"),
        {
          id: "Backspace",
          label: "Backspace",
          meta: true,
          icon: "backspace",
          widthPct: "14.5%",
          symAction: "backspace",
        },
      ],
      [
        lit("\u00b1"), lit("\u00d7"), lit("\u00f7"), lit("\u2260"), lit("\u2248"),
        lit("\u2264"), lit("\u2265"), lit("\u00b0"), lit("\u221e"), lit("\u221a"),
      ],
      [
        lit("\u00a5"), lit("\u20ac"), lit("\u00a3"), lit("\u00a2"), lit("\u20a9"),
        lit("\u00a7"), lit("\u00a9"), lit("\u00ae"), lit("\u2122"),
        {
          id: "Enter",
          label: "Enter",
          meta: true,
          icon: "enter",
          widthPct: "10%",
          symAction: "enter",
        },
      ],
      [
        {
          id: "CompactSym123",
          label: "?123",
          meta: true,
          accent: true,
          widthPct: "11.8%",
          symAction: "page-123",
        },
        lit("\u3001"), lit("\u00b7"), lit("\u2022"), lit("\u2014"), lit("\u2026"),
        lit("\u2190"), lit("\u2192"), lit("\u2191"), lit("\u2193"),
      ],
      bottomRow,
    ];
  }

  // Layer 1 (?123): Mainstream mobile muscle-memory layout (10 digits + 28 high-frequency mobile/URL/CLI ASCII symbols)
  return [
    [
      lit("1"), lit("2"), lit("3"), lit("4"), lit("5"),
      lit("6"), lit("7"), lit("8"), lit("9"), lit("0"),
      {
        id: "Backspace",
        label: "Backspace",
        meta: true,
        icon: "backspace",
        widthPct: "14.5%",
        symAction: "backspace",
      },
    ],
    [
      lit("@"), lit("#"), lit("$"), lit("%"), lit("&"),
      lit("-"), lit("+"), lit("("), lit(")"), lit("/"),
    ],
    [
      lit("*"), lit("\""), lit("'"), lit(":"), lit(";"),
      lit("!"), lit("?"), lit(","), lit("."),
      {
        id: "Enter",
        label: "Enter",
        meta: true,
        icon: "enter",
        widthPct: "10%",
        symAction: "enter",
      },
    ],
    [
      {
        id: "CompactSymMore",
        label: "#+=",
        meta: true,
        accent: true,
        widthPct: "11.8%",
        symAction: "page-sym2",
      },
      lit("_"), lit("="), lit("~"), lit("`"), lit("\\"),
      lit("|"), lit("["), lit("]"), lit("^"),
    ],
    bottomRow,
  ];
}

export function buildCompactRows(lang: "zh" | "en", includeSemicolon = false): SimKeyDef[][] {
  const isZh = lang === "zh";
  const showSemi = isZh && includeSemicolon;
  return [
    [
      { id: "1", label: "1", subLabel: "!" },
      { id: "2", label: "2", subLabel: "@" },
      { id: "3", label: "3", subLabel: "#" },
      { id: "4", label: "4", subLabel: "$" },
      { id: "5", label: "5", subLabel: "%" },
      { id: "6", label: "6", subLabel: "^" },
      { id: "7", label: "7", subLabel: "&" },
      { id: "8", label: "8", subLabel: "*" },
      { id: "9", label: "9", subLabel: "(" },
      { id: "0", label: "0", subLabel: ")" },
      { id: "Backspace", label: "Backspace", meta: true, widthPct: "14.5%" },
    ],
    [
      { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
      { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
    ],
    showSemi
      ? [
          { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
          { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
          { id: ";", label: ";", subLabel: ":" },
          { id: "Enter", label: "Enter", meta: true, widthPct: "9.2%" },
        ]
      : [
          { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
          { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
          { id: "Enter", label: "Enter", meta: true, widthPct: "10%" },
        ],
    [
      { id: "Shift", label: "Shift", meta: true, widthPct: "11.8%" },
      { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
      { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
      isZh ? { id: ",", label: "，" } : { id: ",", label: ",", subLabel: "<" },
      isZh ? { id: ".", label: "。" } : { id: ".", label: ".", subLabel: ">" },
    ],
    [
      { id: "CompactSym123", label: "?123", meta: true, accent: true, widthPct: "12.2%", symAction: "open-123" },
      { id: "Sym", label: "", meta: true, icon: "smiley", widthPct: "7.8%" },
      { id: "Globe", label: "", meta: true, icon: "globe", widthPct: "7.8%" },
      { id: " ", label: "", grow: 1 },
      { id: "Left", label: "", meta: true, icon: "arrow-left", widthPct: "7.8%" },
      { id: "Right", label: "", meta: true, icon: "arrow-right", widthPct: "7.8%" },
      { id: "Close", label: "", meta: true, icon: "dismiss", widthPct: "7.8%" },
    ],
  ];
}

export function buildFullRows(lang: "zh" | "en", pasteLabel: string): SimKeyDef[][] {
  const isZh = lang === "zh";
  return [
    [
      isZh ? { id: "`", label: "·", subLabel: "~" } : { id: "`", label: "`", subLabel: "~" },
      { id: "1", label: "1", subLabel: "!" },
      { id: "2", label: "2", subLabel: "@" },
      { id: "3", label: "3", subLabel: "#" },
      { id: "4", label: "4", subLabel: "$" },
      { id: "5", label: "5", subLabel: "%" },
      { id: "6", label: "6", subLabel: "^" },
      { id: "7", label: "7", subLabel: "&" },
      { id: "8", label: "8", subLabel: "*" },
      { id: "9", label: "9", subLabel: "(" },
      { id: "0", label: "0", subLabel: ")" },
      { id: "-", label: "-", subLabel: "_" },
      { id: "=", label: "=", subLabel: "+" },
      { id: "Backspace", label: "Backspace", meta: true, widthPct: "11.7%" },
    ],
    [
      { id: "Tab", label: "Tab", meta: true, widthPct: "9.4%" },
      { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
      { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
      isZh ? { id: "[", label: "「", subLabel: "『" } : { id: "[", label: "[", subLabel: "{" },
      isZh ? { id: "]", label: "」", subLabel: "』" } : { id: "]", label: "]", subLabel: "}" },
      isZh ? { id: "\\", label: "、", subLabel: "|" } : { id: "\\", label: "\\", subLabel: "|" },
    ],
    [
      { id: "Caps", label: "Caps", meta: true, widthPct: "11.7%" },
      { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
      { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
      { id: ";", label: ";", subLabel: ":" },
      { id: "'", label: "'", subLabel: "\"" },
      { id: "Enter", label: "Enter", meta: true, widthPct: "11.7%" },
    ],
    [
      { id: "Shift", label: "Shift", meta: true, widthPct: "14%" },
      { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
      { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
      isZh ? { id: ",", label: "，" } : { id: ",", label: ",", subLabel: "<" },
      isZh ? { id: ".", label: "。" } : { id: ".", label: ".", subLabel: ">" },
      { id: "/", label: "/", subLabel: "?" },
      { id: "ShiftR", label: "Shift", meta: true, widthPct: "14%" },
    ],
    [
      { id: "Sym", label: "", meta: true, icon: "smiley", widthPct: "7%" },
      { id: "Globe", label: "", meta: true, icon: "globe", widthPct: "7%" },
      { id: " ", label: "", grow: 1 },
      { id: "Left", label: "", meta: true, icon: "arrow-left", widthPct: "7%" },
      { id: "Right", label: "", meta: true, icon: "arrow-right", widthPct: "7%" },
      { id: "Paste", label: pasteLabel, meta: true, widthPct: "7%" },
      { id: "Close", label: "", meta: true, icon: "dismiss", widthPct: "7%" },
    ],
  ];
}

export const TOP_ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "upper-left", labelKey: "appearanceAnchorUpperLeft", style: { left: "8px", top: "0px" } },
  { id: "center-top", labelKey: "appearanceAnchorTop", style: { left: "50%", top: "0px", transform: "translateX(-50%)" } },
  { id: "upper-right", labelKey: "appearanceAnchorUpperRight", style: { right: "8px", top: "0px" } },
];

export const BOTTOM_ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "lower-left", labelKey: "appearanceAnchorLowerLeft", style: { left: "8px", bottom: "0px" } },
  { id: "center-bottom", labelKey: "appearanceAnchorBottom", style: { left: "50%", bottom: "0px", transform: "translateX(-50%)" } },
  { id: "lower-right", labelKey: "appearanceAnchorLowerRight", style: { right: "8px", bottom: "0px" } },
];


export function appendCommittedWord(base: string, word: string): string {
  if (!word) return base;
  const needSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(word);
  return ((needSpace ? `${base} ${word}` : `${base}${word}`)).slice(-36);
}
