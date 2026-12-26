//! Canonical 4-scheme Shuangpin (`flypy`, `zrm`, `ms`, `sogou`) syllable codec & Rime skeleton translator.

use serde_json::{Map, Value};
use std::ffi::c_int;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum ShuangpinScheme {
    Flypy = 1,
    Zrm = 2,
    Ms = 3,
    Sogou = 4,
}

impl ShuangpinScheme {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "flypy" | "xiaohe" => Some(Self::Flypy),
            "zrm" | "ziranma" => Some(Self::Zrm),
            "ms" | "mspy" => Some(Self::Ms),
            "sogou" => Some(Self::Sogou),
            _ => None,
        }
    }

    pub fn from_schema_id(schema_id: &str) -> Option<Self> {
        match schema_id.trim() {
            "double_pinyin_flypy" | "kb_shuangpin_flypy" => Some(Self::Flypy),
            "double_pinyin" | "kb_shuangpin_zrm" => Some(Self::Zrm),
            "double_pinyin_mspy" | "kb_shuangpin_ms" => Some(Self::Ms),
            "double_pinyin_sogou" | "kb_shuangpin_sogou" => Some(Self::Sogou),
            _ => None,
        }
    }
}

pub const CANON_MANDARIN_SYLLABLES: &[&str] = &[
    "a","ai","an","ang","ao",
    "ba","bai","ban","bang","bao","bei","ben","beng","bi","bian","biao","bie","bin","bing","bo","bu",
    "ca","cai","can","cang","cao","ce","cen","ceng","cha","chai","chan","chang","chao","che","chen","cheng","chi","chong","chou","chu","chua","chuai","chuan","chuang","chui","chun","chuo","ci","cong","cou","cu","cuan","cui","cun","cuo",
    "da","dai","dan","dang","dao","de","dei","den","deng","di","dia","dian","diao","die","ding","diu","dong","dou","du","duan","dui","dun","duo",
    "e","ei","en","eng","er",
    "fa","fan","fang","fei","fen","feng","fo","fou","fu",
    "ga","gai","gan","gang","gao","ge","gei","gen","geng","gong","gou","gu","gua","guai","guan","guang","gui","gun","guo",
    "ha","hai","han","hang","hao","he","hei","hen","heng","hong","hou","hu","hua","huai","huan","huang","hui","hun","huo",
    "ji","jia","jian","jiang","jiao","jie","jin","jing","jiong","jiu","ju","juan","jue","jun",
    "ka","kai","kan","kang","kao","ke","kei","ken","keng","kong","kou","ku","kua","kuai","kuan","kuang","kui","kun","kuo",
    "la","lai","lan","lang","lao","le","lei","leng","li","lia","lian","liang","liao","lie","lin","ling","liu","lo","long","lou","lu","luan","lue","lun","luo","lv","lve",
    "ma","mai","man","mang","mao","me","mei","men","meng","mi","mian","miao","mie","min","ming","mo","mou","mu",
    "na","nai","nan","nang","nao","ne","nei","nen","neng","ni","nian","niang","niao","nie","nin","ning","niu","nong","nou","nu","nuan","nue","nuo","nv","nve",
    "o","ou",
    "pa","pai","pan","pang","pao","pei","pen","peng","pi","pian","piao","pie","pin","ping","po","pou","pu",
    "qi","qia","qian","qiang","qiao","qie","qin","qing","qiong","qiu","qu","quan","que","qun",
    "ran","rang","rao","re","ren","reng","ri","rong","rou","ru","rua","ruan","rui","run","ruo",
    "sa","sai","san","sang","sao","se","sen","seng","sha","shai","shan","shang","shao","she","shei","shen","sheng","shi","shou","shu","shua","shuai","shuan","shuang","shui","shun","shuo","si","song","sou","su","suan","sui","sun","suo",
    "ta","tai","tan","tang","tao","te","teng","ti","tian","tiao","tie","ting","tong","tou","tu","tuan","tui","tun","tuo",
    "wa","wai","wan","wang","wei","wen","weng","wo","wu",
    "xi","xia","xian","xiang","xiao","xie","xin","xing","xiong","xiu","xu","xuan","xue","xun",
    "ya","yan","yang","yao","ye","yi","yin","ying","yo","yong","you","yu","yuan","yue","yun",
    "za","zai","zan","zang","zao","ze","zei","zen","zeng","zha","zhai","zhan","zhang","zhao","zhe","zhei","zhen","zheng","zhi","zhong","zhou","zhu","zhua","zhuai","zhuan","zhuang","zhui","zhun","zhuo","zi","zong","zou","zu","zuan","zui","zun","zuo",
];

#[inline]
pub fn is_canonical_syllable(s: &str) -> bool {
    CANON_MANDARIN_SYLLABLES.binary_search(&s).is_ok()
}

pub fn resolve_swipe_shuangpin_mode(state: &Map<String, Value>) -> c_int {
    let rime_on = state.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    if !rime_on {
        return 0;
    }
    let Some(sp) = state.get("shuangpin").and_then(Value::as_object) else {
        return 0;
    };
    let sp_on = sp.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let follow = sp.get("swipeFollow").and_then(Value::as_bool).unwrap_or(false);
    if !sp_on || !follow {
        return 0;
    }
    let sc = sp.get("scheme").and_then(Value::as_str).unwrap_or("flypy");
    ShuangpinScheme::from_name(sc).map(|m| m as c_int).unwrap_or(0)
}

fn map_final(fin: &str, scheme: ShuangpinScheme, compact_26: bool) -> Option<u8> {
    let ch = match scheme {
        ShuangpinScheme::Flypy => match fin {
            "a" => b'a', "e" => b'e', "i" => b'i', "o" => b'o', "u" => b'u', "v" => b'v',
            "iu" => b'q', "ei" => b'w', "uan" | "van" => b'r', "ue" | "ve" => b't',
            "un" | "vn" => b'y', "uo" => b'o', "ie" => b'p', "ong" | "iong" => b's',
            "ai" => b'd', "en" => b'f', "eng" => b'g', "ang" => b'h', "an" => b'j',
            "ing" | "uai" => b'k', "iang" | "uang" => b'l', "ian" => b'm',
            "ou" => b'z', "ia" | "ua" => b'x', "iao" => b'n', "ao" => b'c',
            "ui" => b'v', "in" => b'b',
            _ => return None,
        },
        ShuangpinScheme::Zrm => match fin {
            "a" => b'a', "e" => b'e', "i" => b'i', "o" => b'o', "u" => b'u', "v" => b'v',
            "iu" => b'q', "ia" | "ua" => b'w', "uan" | "van" => b'r', "ue" | "ve" => b't',
            "ing" | "uai" => b'y', "uo" => b'o', "un" | "vn" => b'p',
            "ong" | "iong" => b's', "iang" | "uang" => b'd', "en" => b'f', "eng" => b'g',
            "ang" => b'h', "an" => b'j', "ao" => b'k', "ai" => b'l', "ian" => b'm',
            "ei" => b'z', "ie" => b'x', "iao" => b'c', "ui" => b'v', "ou" => b'b', "in" => b'n',
            _ => return None,
        },
        ShuangpinScheme::Ms | ShuangpinScheme::Sogou => match fin {
            "a" => b'a', "e" => b'e', "i" => b'i', "o" => b'o', "u" => b'u', "v" => b'y',
            "iu" => b'q', "ia" | "ua" => b'w', "uan" | "van" => b'r', "ue" | "ve" => b't',
            "uai" => b'y', "uo" => b'o', "un" | "vn" => b'p',
            "ong" | "iong" => b's', "iang" | "uang" => b'd', "en" => b'f', "eng" => b'g',
            "ang" => b'h', "an" => b'j', "ao" => b'k', "ai" => b'l', "ian" => b'm',
            "ei" => b'z', "ie" => b'x', "iao" => b'c', "ui" => b'v', "ou" => b'b', "in" => b'n',
            "ing" => if compact_26 { b'y' } else { b';' },
            _ => return None,
        },
    };
    Some(ch)
}

pub fn syllable_to_shuangpin(syl: &str, scheme: ShuangpinScheme, compact_26: bool) -> Option<[u8; 2]> {
    if !is_canonical_syllable(syl) {
        return None;
    }
    let zero = match scheme {
        ShuangpinScheme::Flypy => match syl {
            "a" => Some(*b"aa"), "ai" => Some(*b"ad"), "an" => Some(*b"aj"), "ang" => Some(*b"ah"), "ao" => Some(*b"ac"),
            "e" => Some(*b"ee"), "ei" => Some(*b"ew"), "en" => Some(*b"ef"), "eng" => Some(*b"eg"), "er" => Some(*b"er"),
            "o" => Some(*b"oo"), "ou" => Some(*b"oz"),
            _ => None,
        },
        ShuangpinScheme::Zrm => match syl {
            "a" => Some(*b"aa"), "ai" => Some(*b"al"), "an" => Some(*b"aj"), "ang" => Some(*b"ah"), "ao" => Some(*b"ak"),
            "e" => Some(*b"ee"), "ei" => Some(*b"ez"), "en" => Some(*b"ef"), "eng" => Some(*b"eg"), "er" => Some(*b"er"),
            "o" => Some(*b"oo"), "ou" => Some(*b"ob"),
            _ => None,
        },
        ShuangpinScheme::Ms | ShuangpinScheme::Sogou => match syl {
            "a" => Some(*b"oa"), "ai" => Some(*b"ol"), "an" => Some(*b"oj"), "ang" => Some(*b"oh"), "ao" => Some(*b"ok"),
            "e" => Some(*b"oe"), "ei" => Some(*b"oz"), "en" => Some(*b"of"), "eng" => Some(*b"og"), "er" => Some(*b"or"),
            "o" => Some(*b"oo"), "ou" => Some(*b"ob"),
            _ => None,
        },
    };
    if let Some(z) = zero {
        return Some(z);
    }
    let (ini, fin) = if let Some(rest) = syl.strip_prefix("zh") {
        (b'v', rest)
    } else if let Some(rest) = syl.strip_prefix("ch") {
        (b'i', rest)
    } else if let Some(rest) = syl.strip_prefix("sh") {
        (b'u', rest)
    } else {
        (syl.as_bytes()[0], &syl[1..])
    };
    let fch = map_final(fin, scheme, compact_26)?;
    Some([ini, fch])
}

fn segment_unseparated_pinyin<'a>(s: &'a str, idx: usize, out: &mut Vec<&'a str>) -> bool {
    if idx == s.len() {
        return true;
    }
    let max_ln = (s.len() - idx).min(6);
    for ln in (1..=max_ln).rev() {
        let piece = &s[idx..idx + ln];
        if is_canonical_syllable(piece) {
            out.push(piece);
            if segment_unseparated_pinyin(s, idx + ln, out) {
                return true;
            }
            out.pop();
        }
    }
    false
}

/// Converts a canonical full-Pinyin skeleton (e.g. `"shuang'pin"` or `"shuangpin"`) into the
/// active Rime schema's input string (`"ul'pb"` for `double_pinyin_flypy`, unchanged for full-Pinyin).
pub fn encode_skeleton_for_rime_schema(skeleton: &str, schema_id: &str) -> String {
    let clean = skeleton.trim_matches('\'');
    if clean.is_empty() {
        return String::new();
    }
    let Some(scheme) = ShuangpinScheme::from_schema_id(schema_id) else {
        return clean.to_string();
    };
    if clean.contains('\'') {
        let parts: Vec<&str> = clean.split('\'').filter(|p| !p.is_empty()).collect();
        if parts.is_empty() {
            return String::new();
        }
        let mut mapped = Vec::with_capacity(parts.len());
        for p in &parts {
            if let Some(code2) = syllable_to_shuangpin(p, scheme, false) {
                mapped.push(String::from_utf8_lossy(&code2).into_owned());
            } else {
                // Already a Shuangpin token or literal
                return clean.to_string();
            }
        }
        return mapped.join("'");
    }

    // If unseparated (e.g. "shuangpin", length > 2 or canonical syllable), try greedy full-Pinyin segmentation
    let mut segs = Vec::new();
    if (clean.len() != 2 || is_canonical_syllable(clean)) && segment_unseparated_pinyin(clean, 0, &mut segs) {
        let mut out = String::with_capacity(segs.len() * 3);
        for (i, sy) in segs.iter().enumerate() {
            if let Some(c2) = syllable_to_shuangpin(sy, scheme, false) {
                if i > 0 {
                    out.push('\'');
                }
                out.push(c2[0] as char);
                out.push(c2[1] as char);
            } else {
                return clean.to_string();
            }
        }
        return out;
    }
    clean.to_string()
}
