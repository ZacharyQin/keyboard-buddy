#![allow(unsafe_op_in_unsafe_fn, dead_code)]
//! Native zero-RssAnon speech cleanup engine:
//! - `lexicon.aicl` (14.4 MiB mmap): MIT jieba + Steam/Tech lexicon words, pypinyin graph, prefix2, homophone_2
//! - `bert_mlm.aicb` (113.8 MiB mmap): 12-layer INT8 MacBERT4CSC (`shibing624/macbert4csc-base-chinese`) with sparse-MASK scoring
//! - `firered_punc.aicb` (97.6 MiB lazy mmap): 12-layer INT8 BERT (`FireRedPunc`) for unpunctuated text

use super::simd::{
    QuantAct, axpy_f32, dot_f32, dot_i8_1x1, enter_worker_pool, gelu_inplace,
    layer_norm_inplace as simd_layer_norm_inplace, par_for, qgemm_per_row, qgemm_per_row_into,
    quantize_one_row, quantize_rows_into, softmax_norm_f32,
};
use super::mmap::Mmap;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::{Path, PathBuf};
use serde_json::Value;
use std::os::unix::fs::MetadataExt;
use std::sync::{Arc, Mutex, OnceLock};

const PROTECTED_CHARS: &str =
    "零〇一二三四五六七八九十百千万亿两不没无未别勿禁否非莫甭他她它的得地在再做作和或也了过是着这那就有我你";
const CLAUSE_MARKS: &[char] = &['，', '。', '！', '？', '、', '；', '：', ',', '.', '!', '?', ';', ':'];
const PUNC_TAGS: &[&str] = &["", "，", "。", "？", "！"];

#[inline]
fn is_han(ch: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&ch)
}

#[inline]
fn is_protected(ch: char) -> bool {
    PROTECTED_CHARS.contains(ch)
}

#[inline]
fn align_up(pos: usize, a: usize) -> usize {
    (pos + (a - 1)) & !(a - 1)
}

// ---------------------------------------------------------------------------
// 1. mmap Lexicon (.aicl)
// ---------------------------------------------------------------------------

#[repr(C)]
#[derive(Clone, Copy)]
struct WordEntry {
    key: [u16; 6],
    freq: u32,
}

pub struct Lexicon {
    mmap: Mmap,
    num_sounds: usize,
    num_words: usize,
    num_prefix2: usize,
    num_homo2_groups: usize,
    off_han_sounds: usize,
    off_adj: usize,
    off_phon_offsets: usize,
    off_phon_cands: usize,
    off_words: usize,
    off_prefix2: usize,
    off_homo2_groups: usize,
    off_homo2_items: usize,
    vocab_size: usize,
    off_vocab_offsets: usize,
    off_vocab_blob: usize,
    vocab_blob_len: usize,
    vocab_slots: Vec<u16>,
    vocab_mask: usize,
    pub cls_id: u16,
    pub sep_id: u16,
    pub mask_id: u16,
    pub unk_id: u16,
}

impl Lexicon {
    pub fn load(path: &Path) -> Result<Arc<Self>, String> {
        let f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let mmap = unsafe { Mmap::map(&f).map_err(|e| format!("mmap aicl: {e}"))? };
        if mmap.len() < 64 || &mmap[..8] != b"AICL\x01\x00\x00\x00" {
            return Err("Invalid AICL header".into());
        }
        let rd_u32 = |off: usize| -> usize {
            u32::from_le_bytes(mmap[off..off + 4].try_into().unwrap()) as usize
        };
        let vocab_size = rd_u32(8);
        let num_sounds = rd_u32(12);
        let num_words = rd_u32(16);
        let num_prefix2 = rd_u32(20);
        let num_homo2_groups = rd_u32(24);
        let num_homo2_items = rd_u32(28);
        let num_phon_cands = rd_u32(32);
        let vocab_blob_len = rd_u32(36);

        let mut cur = 64usize;
        let mut take_sec = |bytes: usize| -> Result<usize, String> {
            cur = align_up(cur, 8);
            let off = cur;
            if off + bytes > mmap.len() {
                return Err("Truncated AICL section".into());
            }
            cur += bytes;
            Ok(off)
        };

        let off_han_sounds = take_sec(20992 * 2)?;
        let off_adj = take_sec(num_sounds * num_sounds)?;
        let off_phon_offsets = take_sec((num_sounds + 1) * 4)?;
        let off_phon_cands = take_sec(num_phon_cands * 4)?;
        let off_words = take_sec(num_words * std::mem::size_of::<WordEntry>())?;
        let off_prefix2 = take_sec(num_prefix2 * 4)?;
        let off_homo2_groups = take_sec(num_homo2_groups * 12)?;
        let off_homo2_items = take_sec(num_homo2_items * 8)?;
        let off_vocab_offsets = take_sec((vocab_size + 1) * 4)?;
        let off_vocab_blob = take_sec(vocab_blob_len)?;

        let v_offs = unsafe {
            std::slice::from_raw_parts(
                mmap.as_ptr().add(off_vocab_offsets) as *const u32,
                vocab_size + 1,
            )
        };
        let v_blob = &mmap[off_vocab_blob..off_vocab_blob + vocab_blob_len];
        if vocab_size >= u16::MAX as usize {
            return Err("AICL vocab_size exceeds u16::MAX - 1".into());
        }
        let cap = (vocab_size.saturating_mul(2)).next_power_of_two().max(64);
        let vocab_mask = cap - 1;
        let mut vocab_slots = vec![0u16; cap];
        for i in 0..vocab_size {
            let s = v_offs[i] as usize;
            let e = v_offs[i + 1] as usize;
            let tok_bytes = &v_blob[s..e];
            let mut slot = Self::hash_vocab_bytes(tok_bytes) & vocab_mask;
            while vocab_slots[slot] != 0 {
                let existing = (vocab_slots[slot] - 1) as usize;
                let es = v_offs[existing] as usize;
                let ee = v_offs[existing + 1] as usize;
                if &v_blob[es..ee] == tok_bytes {
                    break;
                }
                slot = (slot + 1) & vocab_mask;
            }
            vocab_slots[slot] = (i as u16) + 1;
        }

        let mut out_lex = Self {
            mmap,
            num_sounds,
            num_words,
            num_prefix2,
            num_homo2_groups,
            off_han_sounds,
            off_adj,
            off_phon_offsets,
            off_phon_cands,
            off_words,
            off_prefix2,
            off_homo2_groups,
            off_homo2_items,
            vocab_size,
            off_vocab_offsets,
            off_vocab_blob,
            vocab_blob_len,
            vocab_slots,
            vocab_mask,
            cls_id: 0,
            sep_id: 0,
            mask_id: 0,
            unk_id: 0,
        };
        out_lex.cls_id = out_lex.lookup_vocab("[CLS]").ok_or("missing [CLS]")?;
        out_lex.sep_id = out_lex.lookup_vocab("[SEP]").ok_or("missing [SEP]")?;
        out_lex.mask_id = out_lex.lookup_vocab("[MASK]").ok_or("missing [MASK]")?;
        out_lex.unk_id = out_lex.lookup_vocab("[UNK]").ok_or("missing [UNK]")?;

        Ok(Arc::new(out_lex))
    }

    #[inline]
    fn hash_vocab_bytes(bytes: &[u8]) -> usize {
        let mut h = 0xcbf29ce484222325u64;
        for &b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        (h ^ (h >> 32)) as usize
    }

    #[inline]
    fn lookup_vocab(&self, tok_lower: &str) -> Option<u16> {
        let needle = tok_lower.as_bytes();
        let v_offs = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_vocab_offsets) as *const u32,
                self.vocab_size + 1,
            )
        };
        let v_blob = &self.mmap[self.off_vocab_blob..self.off_vocab_blob + self.vocab_blob_len];
        let mut slot = Self::hash_vocab_bytes(needle) & self.vocab_mask;
        loop {
            let entry = self.vocab_slots[slot];
            if entry == 0 {
                return None;
            }
            let id = (entry - 1) as usize;
            let s = v_offs[id] as usize;
            let e = v_offs[id + 1] as usize;
            if &v_blob[s..e] == needle {
                return Some(id as u16);
            }
            slot = (slot + 1) & self.vocab_mask;
        }
    }

    #[inline]
    pub fn token_id(&self, tok_lower: &str) -> u16 {
        self.lookup_vocab(tok_lower).unwrap_or(self.unk_id)
    }

    #[inline]
    pub fn contains_vocab(&self, tok_lower: &str) -> bool {
        self.lookup_vocab(tok_lower).is_some()
    }

    #[inline]
    pub fn sound_id(&self, ch: char) -> Option<usize> {
        if !is_han(ch) {
            return None;
        }
        let arr = unsafe {
            std::slice::from_raw_parts(self.mmap.as_ptr().add(self.off_han_sounds) as *const u16, 20992)
        };
        let sid = arr[(ch as usize) - 0x4E00];
        if sid == 0xFFFF { None } else { Some(sid as usize) }
    }

    pub fn phonetic_candidates(&self, old_ch: char, out: &mut Vec<(u16, char)>) {
        out.clear();
        let Some(s1) = self.sound_id(old_ch) else {
            return;
        };
        let adj = &self.mmap[self.off_adj..self.off_adj + self.num_sounds * self.num_sounds];
        let offs = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_phon_offsets) as *const u32,
                self.num_sounds + 1,
            )
        };
        let total_cands = offs[self.num_sounds] as usize;
        let cands = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_phon_cands) as *const [u16; 2],
                total_cands,
            )
        };
        let old_cp = old_ch as u16;
        let row = &adj[s1 * self.num_sounds..(s1 + 1) * self.num_sounds];
        for (s2, &flag) in row.iter().enumerate() {
            if flag != 0 {
                let start = offs[s2] as usize;
                let end = offs[s2 + 1] as usize;
                for &[vid, cp] in &cands[start..end] {
                    if cp != old_cp {
                        if let Some(ch) = char::from_u32(cp as u32) {
                            out.push((vid, ch));
                        }
                    }
                }
            }
        }
    }

    #[inline]
    pub fn word_freq(&self, slice: &[char]) -> u32 {
        let len = slice.len();
        if !(2..=5).contains(&len) {
            return 0;
        }
        let mut k6 = [0u16; 6];
        k6[0] = len as u16;
        for (i, &ch) in slice.iter().enumerate() {
            let cp = ch as u32;
            if cp > 0xFFFF {
                return 0;
            }
            k6[i + 1] = cp as u16;
        }
        let words = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_words) as *const WordEntry,
                self.num_words,
            )
        };
        match words.binary_search_by(|e| e.key.cmp(&k6)) {
            Ok(idx) => words[idx].freq,
            Err(_) => 0,
        }
    }

    pub fn best_word_freq(&self, chars: &[char], pos: usize) -> u32 {
        let n_chars = chars.len();
        let mut best = 0u32;
        for n in 2..=5 {
            if n > n_chars {
                continue;
            }
            let start_lo = pos.saturating_sub(n - 1);
            let start_hi = pos.min(n_chars - n);
            for i in start_lo..=start_hi {
                let f = self.word_freq(&chars[i..i + n]);
                if f > best {
                    best = f;
                }
            }
        }
        best
    }

    #[inline]
    pub fn is_known(&self, chars: &[char], pos: usize) -> bool {
        self.best_word_freq(chars, pos) > 0
    }

    #[inline]
    pub fn has_prefix2(&self, c0: char, c1: char) -> bool {
        let (u0, u1) = (c0 as u32, c1 as u32);
        if u0 > 0xFFFF || u1 > 0xFFFF {
            return false;
        }
        let key = (u0 << 16) | u1;
        let arr = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_prefix2) as *const u32,
                self.num_prefix2,
            )
        };
        arr.binary_search(&key).is_ok()
    }

    pub fn homo2_raw_by_sig(&self, sig: u32) -> Option<&[[u16; 4]]> {
        let groups = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_homo2_groups) as *const [u32; 3],
                self.num_homo2_groups,
            )
        };
        let idx = groups.binary_search_by_key(&sig, |g| g[0]).ok()?;
        let start = groups[idx][1] as usize;
        let end = groups[idx][2] as usize;
        let items = unsafe {
            std::slice::from_raw_parts(
                self.mmap.as_ptr().add(self.off_homo2_items) as *const [u16; 4],
                end,
            )
        };
        Some(&items[start..end])
    }

    pub fn homo2_alternatives(&self, c0: char, c1: char) -> Option<&[[u16; 4]]> {
        let s0 = self.sound_id(c0)? as u32;
        let s1 = self.sound_id(c1)? as u32;
        let sig = (s0 << 16) | s1;
        let sub = self.homo2_raw_by_sig(sig)?;
        let (u0, u1) = (c0 as u16, c1 as u16);
        if sub.iter().any(|it| it[0] == u0 && it[1] == u1) {
            Some(sub)
        } else {
            None
        }
    }
}

// ---------------------------------------------------------------------------
// 1b. Dynamic Voice Lexicon Overlay (custom_phrase.txt + enabled dict-addons)
// ---------------------------------------------------------------------------

const MAX_OVERLAY_WORDS: usize = 56_000;
const MAX_OVERLAY_HOMO2_GROUPS: usize = 20_000;
const MAX_OVERLAY_HOMO2_PER_GROUP: usize = 8;
const MAX_OVERLAY_SOUND_PHRASES: usize = 24_000;

#[derive(Clone, Copy)]
pub struct SoundPhraseEntry {
    pub len: u8,
    pub tier: u8, // 2 = user custom_phrase.txt, 1 = curated/enabled dict-addon
    pub ambiguous: bool,
    pub chars: [u16; 6],
}

#[derive(Default)]
pub struct VoiceLexiconOverlay {
    words: Vec<([u16; 6], u32)>,
    prefix2: Vec<u32>,
    homo2: HashMap<u32, Vec<[u16; 4]>>,
    sound_phrases: HashMap<u64, SoundPhraseEntry>,
    sound_len_mask: u8,
}

#[inline]
fn hash_sound_seq(sids: &[Option<usize>]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ (sids.len() as u64);
    for sid in sids {
        let v = sid.unwrap_or(0xFFFF) as u64;
        h ^= v;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn overlay_file_stamp(p: &Path) -> (u64, i64, i64) {
    match std::fs::metadata(p) {
        Ok(m) => (m.len(), m.mtime(), m.mtime_nsec()),
        Err(_) => (0, 0, 0),
    }
}

impl VoiceLexiconOverlay {
    #[inline]
    pub fn word_freq(&self, slice: &[char]) -> u32 {
        let len = slice.len();
        if !(2..=5).contains(&len) || self.words.is_empty() {
            return 0;
        }
        let mut k6 = [0u16; 6];
        k6[0] = len as u16;
        for (i, &ch) in slice.iter().enumerate() {
            let cp = ch as u32;
            if cp > 0xFFFF {
                return 0;
            }
            k6[i + 1] = cp as u16;
        }
        match self.words.binary_search_by(|e| e.0.cmp(&k6)) {
            Ok(idx) => self.words[idx].1,
            Err(_) => 0,
        }
    }

    #[inline]
    pub fn has_prefix2(&self, c0: char, c1: char) -> bool {
        if self.prefix2.is_empty() {
            return false;
        }
        let (u0, u1) = (c0 as u32, c1 as u32);
        if u0 > 0xFFFF || u1 > 0xFFFF {
            return false;
        }
        let key = (u0 << 16) | u1;
        self.prefix2.binary_search(&key).is_ok()
    }

    pub fn load_for_data_dir(lex: &Lexicon, data_dir: &Path) -> Option<Arc<Self>> {
        static CACHE: OnceLock<Mutex<Option<(String, Arc<VoiceLexiconOverlay>)>>> = OnceLock::new();
        let state_file = data_dir.join("state.json");
        let custom_phrase = data_dir.join("rime-user/custom_phrase.txt");
        let (st_sz, st_mt, st_ns) = overlay_file_stamp(&state_file);
        let (cp_sz, cp_mt, cp_ns) = overlay_file_stamp(&custom_phrase);

        let mut raw_enabled: Vec<String> = Vec::new();
        if st_sz > 0
            && let Ok(raw) = std::fs::read_to_string(&state_file)
            && let Ok(val) = serde_json::from_str::<Value>(&raw)
            && let Some(arr) = val.get("enabledAddons").and_then(Value::as_array)
        {
            for item in arr {
                if let Some(s) = item.as_str() {
                    raw_enabled.push(s.to_string());
                }
            }
        }

        // Order high-signal daily/gaming addons ahead of massive encyclopedic addons
        let addon_rank = |id: &str| -> u8 {
            match id {
                "steam-local-library" => 0,
                "deck-tech-gaming" => 1,
                "sogou-popular-current" => 2,
                "zhwiki-web-slang" => 3,
                "mw2fcitx-moegirl" => 4,
                _ => 5,
            }
        };
        raw_enabled.sort_by_key(|a| addon_rank(a));

        let mut sig = format!(
            "{}:{st_sz}:{st_mt}:{st_ns}|cp:{cp_sz}:{cp_mt}:{cp_ns}",
            data_dir.display()
        );
        let mut addon_files: Vec<(PathBuf, bool)> = Vec::new();
        for aid in &raw_enabled {
            let adir = data_dir.join("repos").join(aid);
            let is_curated = matches!(
                aid.as_str(),
                "steam-local-library" | "deck-tech-gaming" | "sogou-popular-current" | "zhwiki-web-slang"
            );
            if let Ok(rd) = std::fs::read_dir(&adir) {
                let mut dfs: Vec<PathBuf> = rd
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_file()
                            && p.file_name()
                                .and_then(|s| s.to_str())
                                .is_some_and(|s| s.ends_with(".dict.yaml"))
                    })
                    .collect();
                dfs.sort();
                for df in dfs {
                    let (sz, mt, ns) = overlay_file_stamp(&df);
                    if sz > 0 {
                        sig.push_str(&format!("|{}:{sz}:{mt}:{ns}", df.display()));
                        addon_files.push((df, is_curated));
                    }
                }
            }
        }

        if cp_sz == 0 && addon_files.is_empty() {
            return None;
        }

        let lock = CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = lock.lock()
            && let Some((cached_sig, arc)) = guard.as_ref()
            && cached_sig == &sig
        {
            return Some(arc.clone());
        }

        let mut word_map: HashMap<[u16; 6], u32> = HashMap::new();
        let mut pref_set: HashSet<u32> = HashSet::new();
        let mut homo2: HashMap<u32, Vec<[u16; 4]>> = HashMap::new();
        let mut sound_phrases: HashMap<u64, SoundPhraseEntry> = HashMap::new();
        let mut sound_len_mask: u8 = 0;

        let mut ingest_word = |w: &str, tier: u8, synth_freq: u32, allow_sound_phrase: bool| -> bool {
            if tier == 1 && word_map.len() >= MAX_OVERLAY_WORDS && homo2.len() >= MAX_OVERLAY_HOMO2_GROUPS {
                return false;
            }
            let mut cbuf = [' '; 6];
            let mut clen = 0usize;
            for ch in w.chars() {
                if !is_han(ch) || (ch as u32) > 0xFFFF {
                    return true;
                }
                if clen >= 6 {
                    return true;
                }
                cbuf[clen] = ch;
                clen += 1;
            }
            if clen < 2 {
                return true;
            }

            if clen <= 5 && (tier == 2 || word_map.len() < MAX_OVERLAY_WORDS) {
                let mut k6 = [0u16; 6];
                k6[0] = clen as u16;
                for i in 0..clen {
                    k6[i + 1] = cbuf[i] as u16;
                }
                let e = word_map.entry(k6).or_insert(0);
                if synth_freq > *e {
                    *e = synth_freq;
                }
                if clen >= 3 {
                    let pk = ((cbuf[0] as u32) << 16) | (cbuf[1] as u32);
                    pref_set.insert(pk);
                }
            }

            if clen == 2 {
                if let (Some(s0), Some(s1)) = (lex.sound_id(cbuf[0]), lex.sound_id(cbuf[1])) {
                    let mut b0 = [0u8; 4];
                    let mut b1 = [0u8; 4];
                    let v0 = lex.token_id(cbuf[0].encode_utf8(&mut b0));
                    let v1 = lex.token_id(cbuf[1].encode_utf8(&mut b1));
                    if v0 != lex.unk_id && v1 != lex.unk_id {
                        let hsig = ((s0 as u32) << 16) | (s1 as u32);
                        let can_add_group = tier == 2
                            || homo2.contains_key(&hsig)
                            || homo2.len() < MAX_OVERLAY_HOMO2_GROUPS;
                        if can_add_group {
                            let grp = homo2.entry(hsig).or_default();
                            let item = [cbuf[0] as u16, cbuf[1] as u16, v0, v1];
                            if !grp.iter().any(|x| x[0] == item[0] && x[1] == item[1])
                                && (tier == 2 || grp.len() < MAX_OVERLAY_HOMO2_PER_GROUP)
                            {
                                grp.push(item);
                            }
                        }
                    }
                }
            }

            let want_sound = allow_sound_phrase && (tier == 2 || clen >= 3);
            if want_sound && (tier == 2 || sound_phrases.len() < MAX_OVERLAY_SOUND_PHRASES) {
                let mut sids = [None; 6];
                for i in 0..clen {
                    let Some(sid) = lex.sound_id(cbuf[i]) else {
                        return true;
                    };
                    sids[i] = Some(sid);
                }
                let h = hash_sound_seq(&sids[..clen]);
                let mut uchars = [0u16; 6];
                for i in 0..clen {
                    uchars[i] = cbuf[i] as u16;
                }
                if let Some(prev) = sound_phrases.get_mut(&h) {
                    if tier > prev.tier {
                        *prev = SoundPhraseEntry {
                            len: clen as u8,
                            tier,
                            ambiguous: false,
                            chars: uchars,
                        };
                    } else if tier == prev.tier
                        && ((prev.len as usize) != clen || prev.chars[..clen] != uchars[..clen])
                    {
                        prev.ambiguous = true;
                    }
                } else {
                    sound_phrases.insert(
                        h,
                        SoundPhraseEntry {
                            len: clen as u8,
                            tier,
                            ambiguous: false,
                            chars: uchars,
                        },
                    );
                    sound_len_mask |= 1u8 << (clen as u8);
                }
            }
            true
        };

        // 1. User custom_phrase.txt (highest priority tier = 2)
        if cp_sz > 0
            && let Ok(txt) = std::fs::read_to_string(&custom_phrase)
        {
            for raw_ln in txt.lines() {
                let ln = raw_ln.trim();
                if ln.is_empty() || ln.starts_with('#') {
                    continue;
                }
                let mut cols = ln.split('\t');
                let Some(word) = cols.next() else { continue };
                let _code = cols.next();
                let wt = cols
                    .next()
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .unwrap_or(100_000);
                let _ = ingest_word(word.trim(), 2, 60_000, wt >= 20_000);
            }
        }

        // 2. Enabled dict-addon *.dict.yaml files
        for (df, is_curated) in &addon_files {
            let Ok(txt) = std::fs::read_to_string(df) else { continue };
            let mut in_body = !txt.lines().take(40).any(|l| l.trim() == "...");
            for raw_ln in txt.lines() {
                let ln = raw_ln.trim();
                if !in_body {
                    if ln == "..." {
                        in_body = true;
                    }
                    continue;
                }
                if ln.is_empty() || ln.starts_with('#') || ln == "---" {
                    continue;
                }
                let mut cols = ln.split('\t');
                let Some(word) = cols.next() else { continue };
                let _code = cols.next();
                let wt = cols
                    .next()
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .unwrap_or(60);
                if *is_curated {
                    let _ = ingest_word(word.trim(), 1, 1_500.max(wt.min(8_000)), true);
                } else if !ingest_word(word.trim(), 1, 240.max(wt.min(1_200)), wt >= 80) {
                    break;
                }
            }
        }

        let mut words: Vec<([u16; 6], u32)> = word_map.into_iter().collect();
        words.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let mut prefix2: Vec<u32> = pref_set.into_iter().collect();
        prefix2.sort_unstable();

        let built = Arc::new(Self {
            words,
            prefix2,
            homo2,
            sound_phrases,
            sound_len_mask,
        });
        if let Ok(mut guard) = lock.lock() {
            *guard = Some((sig, built.clone()));
        }
        Some(built)
    }
}

// ---------------------------------------------------------------------------
// 2. mmap INT8 12-Layer Post-Norm BERT (.aicb)
// ---------------------------------------------------------------------------

const BERT_D: usize = 768;
const BERT_HEADS: usize = 12;
const BERT_HD: usize = BERT_D / BERT_HEADS;
const BERT_FF: usize = 3072;

pub const BERT_SCRATCH_MAX_BYTES: usize = 20 * 1024 * 1024;
pub const BERT_SCRATCH_MAX_PACKED_ROWS: usize = 512;

#[inline]
fn resize_exact_vec<T: Copy + Default>(buf: &mut Vec<T>, need: usize) {
    if need > buf.capacity() {
        buf.reserve_exact(need - buf.len());
    }
    if buf.len() != need {
        buf.resize(need, T::default());
    }
}

/// Request-scoped reusable activation & INT8 quantization workspace shared across
/// all 12 Transformer layers, Stage 4 MLM Pass 1/Pass 2, and Stage 5 FireRedPunc.
/// Preserves AICB v1 INT8 weights and bit-exact arithmetic while capping peak
/// workspace heap allocation strictly `<= 20 MiB` (`~15.4 MiB` at 512 packed rows).
pub struct BertScratch {
    pub hidden: Vec<f32>,
    pub q: Vec<f32>,
    pub k: Vec<f32>,
    pub v: Vec<f32>,
    pub attn_out: Vec<f32>,
    pub ffn_buf: Vec<f32>,
    pub quant_act: QuantAct,
    pub quant_ffn: QuantAct,
    pub offsets: Vec<usize>,
    pub row_bounds: Vec<(usize, usize)>,
    pub attn_scores: Vec<f32>,
    peak_bytes: usize,
    encode_passes: usize,
}

impl Default for BertScratch {
    fn default() -> Self {
        Self::new()
    }
}

impl BertScratch {
    pub const fn new() -> Self {
        Self {
            hidden: Vec::new(),
            q: Vec::new(),
            k: Vec::new(),
            v: Vec::new(),
            attn_out: Vec::new(),
            ffn_buf: Vec::new(),
            quant_act: QuantAct::empty(),
            quant_ffn: QuantAct::empty(),
            offsets: Vec::new(),
            row_bounds: Vec::new(),
            attn_scores: Vec::new(),
            peak_bytes: 0,
            encode_passes: 0,
        }
    }

    pub fn allocated_bytes(&self) -> usize {
        (self.hidden.capacity()
            + self.q.capacity()
            + self.k.capacity()
            + self.v.capacity()
            + self.attn_out.capacity()
            + self.ffn_buf.capacity()
            + self.attn_scores.capacity())
            * std::mem::size_of::<f32>()
            + self.quant_act.allocated_bytes()
            + self.quant_ffn.allocated_bytes()
            + self.offsets.capacity() * std::mem::size_of::<usize>()
            + self.row_bounds.capacity() * std::mem::size_of::<(usize, usize)>()
    }

    #[inline]
    pub fn peak_allocated_bytes(&self) -> usize {
        self.peak_bytes.max(self.allocated_bytes())
    }

    #[inline]
    pub fn encode_passes(&self) -> usize {
        self.encode_passes
    }

    #[inline]
    fn record_watermark(&mut self) {
        let cur = self.allocated_bytes();
        if cur > self.peak_bytes {
            self.peak_bytes = cur;
        }
        assert!(
            self.peak_bytes <= BERT_SCRATCH_MAX_BYTES,
            "BertScratch exceeded 20 MiB budget: {} > {}",
            self.peak_bytes,
            BERT_SCRATCH_MAX_BYTES
        );
    }
}

#[derive(Clone, Copy)]
struct QLinOff {
    w_off: usize,
    s_off: usize,
    b_off: usize,
    rows: usize,
    cols: usize,
}

struct BertLayerOff {
    wq: QLinOff,
    wk: QLinOff,
    wv: QLinOff,
    wo: QLinOff,
    ff1: QLinOff,
    ff2: QLinOff,
    attn_ln_w: usize,
    attn_ln_b: usize,
    out_ln_w: usize,
    out_ln_b: usize,
}

enum BertHeadOff {
    Mlm {
        trans: QLinOff,
        ln_w: usize,
        ln_b: usize,
        decoder: QLinOff,
    },
    Punc {
        classifier: QLinOff,
    },
}

pub struct BertModel {
    mmap: Mmap,
    vocab_size: usize,
    max_pos: usize,
    w_emb_off: usize,
    p_emb_off: usize,
    t_emb_off: usize,
    w_emb_s: f32,
    p_emb_s: f32,
    t_emb_s: f32,
    w_emb_z: f32,
    p_emb_z: f32,
    t_emb_z: f32,
    emb_ln_w: usize,
    emb_ln_b: usize,
    layers: Vec<BertLayerOff>,
    head: BertHeadOff,
}

impl BertModel {
    pub fn load(path: &Path) -> Result<Arc<Self>, String> {
        let f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let mmap = unsafe { Mmap::map(&f).map_err(|e| format!("mmap aicb: {e}"))? };
        if mmap.len() < 64 || &mmap[..8] != b"AICB\x01\x00\x00\x00" {
            return Err("Invalid AICB header".into());
        }
        let rd_u32 = |o: usize| u32::from_le_bytes(mmap[o..o + 4].try_into().unwrap()) as usize;
        let rd_f32 = |o: usize| f32::from_le_bytes(mmap[o..o + 4].try_into().unwrap());

        let kind = rd_u32(8);
        let vocab_size = rd_u32(12);
        let max_pos = rd_u32(16);
        let type_vocab = rd_u32(20);
        let d_model = rd_u32(24);
        let n_heads = rd_u32(28);
        let d_ff = rd_u32(32);
        let n_layers = rd_u32(36);
        let out_dim = rd_u32(40);
        if d_model != BERT_D || n_heads != BERT_HEADS || d_ff != BERT_FF {
            return Err("Unexpected BERT dimensions".into());
        }
        let w_emb_s = rd_f32(44);
        let p_emb_s = rd_f32(48);
        let t_emb_s = rd_f32(52);
        let w_emb_z = mmap[56] as f32;
        let p_emb_z = mmap[57] as f32;
        let t_emb_z = mmap[58] as f32;

        let mut cur = 64usize;
        let take_blk = |cur: &mut usize, bytes: usize, len: usize| -> Result<usize, String> {
            *cur = align_up(*cur, 64);
            let off = *cur;
            if off + bytes > len {
                return Err("Truncated AICB file".into());
            }
            *cur += bytes;
            Ok(off)
        };
        let take_qlin =
            |cur: &mut usize, rows: usize, cols: usize, len: usize| -> Result<QLinOff, String> {
                let w_off = take_blk(cur, rows * cols, len)?;
                let s_off = take_blk(cur, rows * 4, len)?;
                let b_off = take_blk(cur, rows * 4, len)?;
                Ok(QLinOff {
                    w_off,
                    s_off,
                    b_off,
                    rows,
                    cols,
                })
            };

        let total = mmap.len();
        let w_emb_off = take_blk(&mut cur, vocab_size * BERT_D, total)?;
        let p_emb_off = take_blk(&mut cur, max_pos * BERT_D, total)?;
        let t_emb_off = take_blk(&mut cur, type_vocab * BERT_D, total)?;
        let emb_ln_w = take_blk(&mut cur, BERT_D * 4, total)?;
        let emb_ln_b = take_blk(&mut cur, BERT_D * 4, total)?;

        let mut layers = Vec::with_capacity(n_layers);
        for _ in 0..n_layers {
            let wq = take_qlin(&mut cur, BERT_D, BERT_D, total)?;
            let wk = take_qlin(&mut cur, BERT_D, BERT_D, total)?;
            let wv = take_qlin(&mut cur, BERT_D, BERT_D, total)?;
            let wo = take_qlin(&mut cur, BERT_D, BERT_D, total)?;
            let ff1 = take_qlin(&mut cur, BERT_FF, BERT_D, total)?;
            let ff2 = take_qlin(&mut cur, BERT_D, BERT_FF, total)?;
            let attn_ln_w = take_blk(&mut cur, BERT_D * 4, total)?;
            let attn_ln_b = take_blk(&mut cur, BERT_D * 4, total)?;
            let out_ln_w = take_blk(&mut cur, BERT_D * 4, total)?;
            let out_ln_b = take_blk(&mut cur, BERT_D * 4, total)?;
            layers.push(BertLayerOff {
                wq,
                wk,
                wv,
                wo,
                ff1,
                ff2,
                attn_ln_w,
                attn_ln_b,
                out_ln_w,
                out_ln_b,
            });
        }

        let head = if kind == 1 {
            let trans = take_qlin(&mut cur, BERT_D, BERT_D, total)?;
            let ln_w = take_blk(&mut cur, BERT_D * 4, total)?;
            let ln_b = take_blk(&mut cur, BERT_D * 4, total)?;
            let decoder = take_qlin(&mut cur, out_dim, BERT_D, total)?;
            BertHeadOff::Mlm {
                trans,
                ln_w,
                ln_b,
                decoder,
            }
        } else {
            let classifier = take_qlin(&mut cur, out_dim, BERT_D, total)?;
            BertHeadOff::Punc { classifier }
        };

        Ok(Arc::new(Self {
            mmap,
            vocab_size,
            max_pos,
            w_emb_off,
            p_emb_off,
            t_emb_off,
            w_emb_s,
            p_emb_s,
            t_emb_s,
            w_emb_z,
            p_emb_z,
            t_emb_z,
            emb_ln_w,
            emb_ln_b,
            layers,
            head,
        }))
    }

    #[inline]
    fn f32s(&self, off: usize, count: usize) -> &[f32] {
        unsafe { std::slice::from_raw_parts(self.mmap.as_ptr().add(off) as *const f32, count) }
    }

    #[inline]
    fn i8s(&self, off: usize, count: usize) -> &[i8] {
        unsafe { std::slice::from_raw_parts(self.mmap.as_ptr().add(off) as *const i8, count) }
    }

    #[inline]
    fn linear(&self, act_q: &QuantAct, ql: &QLinOff) -> Vec<f32> {
        qgemm_per_row(
            act_q,
            self.i8s(ql.w_off, ql.rows * ql.cols),
            ql.rows,
            self.f32s(ql.s_off, ql.rows),
            Some(self.f32s(ql.b_off, ql.rows)),
        )
    }

    #[inline]
    fn linear_into(&self, act_q: &QuantAct, ql: &QLinOff, out: &mut Vec<f32>) {
        qgemm_per_row_into(
            act_q,
            self.i8s(ql.w_off, ql.rows * ql.cols),
            ql.rows,
            self.f32s(ql.s_off, ql.rows),
            Some(self.f32s(ql.b_off, ql.rows)),
            out,
        );
    }

    /// Packed zero-pad batch encoder writing directly into reusable `BertScratch` (`<= 20 MiB`).
    /// Concatenates B variable-length windows (`total_rows <= 512`) into `[total_rows, 768]`
    /// with zero per-layer heap allocations across all 12 INT8 Transformer layers.
    pub fn encode_packed_into(&self, windows: &[&[u16]], scratch: &mut BertScratch) -> usize {
        // Hardening ②: Pre-check & clamp window count BEFORE any `offsets` reserve/allocation,
        // and verify `<= 20 MiB` watermark even on the `total_rows == 0` early-return path!
        let capped_windows = &windows[..windows.len().min(BERT_SCRATCH_MAX_PACKED_ROWS)];
        let need_offs = capped_windows.len() + 1;
        assert!(
            need_offs <= BERT_SCRATCH_MAX_PACKED_ROWS + 1,
            "BertScratch need_offs={need_offs} exceeds hard window limit {}",
            BERT_SCRATCH_MAX_PACKED_ROWS + 1
        );
        if need_offs > scratch.offsets.capacity() {
            scratch.offsets.reserve_exact(need_offs - scratch.offsets.len());
        }
        scratch.offsets.clear();
        scratch.offsets.push(0usize);
        let mut rem_budget = BERT_SCRATCH_MAX_PACKED_ROWS;
        for w in capped_windows {
            let l = w.len().min(self.max_pos).min(rem_budget);
            rem_budget -= l;
            let next = scratch.offsets.last().copied().unwrap() + l;
            scratch.offsets.push(next);
        }
        let total_rows = *scratch.offsets.last().unwrap();
        if total_rows == 0 {
            scratch.record_watermark();
            return 0;
        }
        assert!(
            total_rows <= BERT_SCRATCH_MAX_PACKED_ROWS,
            "BertScratch total_rows={total_rows} exceeds hard limit {BERT_SCRATCH_MAX_PACKED_ROWS}"
        );

        resize_exact_vec(&mut scratch.hidden, total_rows * BERT_D);
        let w_u8 = &self.mmap[self.w_emb_off..self.w_emb_off + self.vocab_size * BERT_D];
        let p_u8 = &self.mmap[self.p_emb_off..self.p_emb_off + self.max_pos * BERT_D];
        let t_u8 = &self.mmap[self.t_emb_off..self.t_emb_off + BERT_D];

        for (wi, w) in capped_windows.iter().enumerate() {
            let base = scratch.offsets[wi];
            let slen = scratch.offsets[wi + 1] - base;
            for (pos, &tid) in w[..slen].iter().enumerate() {
                let wid = (tid as usize).min(self.vocab_size - 1);
                let w_row = &w_u8[wid * BERT_D..(wid + 1) * BERT_D];
                let p_row = &p_u8[pos * BERT_D..(pos + 1) * BERT_D];
                let dst = &mut scratch.hidden[(base + pos) * BERT_D..(base + pos + 1) * BERT_D];
                for d in 0..BERT_D {
                    let wv = ((w_row[d] as f32) - self.w_emb_z) * self.w_emb_s;
                    let pv = ((p_row[d] as f32) - self.p_emb_z) * self.p_emb_s;
                    let tv = ((t_u8[d] as f32) - self.t_emb_z) * self.t_emb_s;
                    dst[d] = wv + pv + tv;
                }
            }
        }
        layer_norm_inplace(
            &mut scratch.hidden,
            self.f32s(self.emb_ln_w, BERT_D),
            self.f32s(self.emb_ln_b, BERT_D),
        );

        if total_rows > scratch.row_bounds.capacity() {
            scratch.row_bounds.reserve_exact(total_rows - scratch.row_bounds.len());
        }
        scratch.row_bounds.clear();
        let mut max_win = 0usize;
        for wi in 0..capped_windows.len() {
            let s = scratch.offsets[wi];
            let l = scratch.offsets[wi + 1] - s;
            if l > max_win {
                max_win = l;
            }
            for _ in 0..l {
                scratch.row_bounds.push((s, l));
            }
        }

        resize_exact_vec(&mut scratch.attn_out, total_rows * BERT_D);
        resize_exact_vec(&mut scratch.attn_scores, max_win);

        for lyr in &self.layers {
            quantize_rows_into(&scratch.hidden, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, &lyr.wq, &mut scratch.q);
            self.linear_into(&scratch.quant_act, &lyr.wk, &mut scratch.k);
            self.linear_into(&scratch.quant_act, &lyr.wv, &mut scratch.v);

            scratch.attn_out.fill(0.0);
            {
                let q_ref = &scratch.q;
                let k_ref = &scratch.k;
                let v_ref = &scratch.v;
                let rb_ref = &scratch.row_bounds;
                let compute_row = |scores: &mut [f32], (row_idx, dst_row): (usize, &mut [f32])| {
                    let (w_start, w_len) = rb_ref[row_idx];
                    let sc_slice = &mut scores[..w_len];
                    for h in 0..BERT_HEADS {
                        let ho = h * BERT_HD;
                        let qh = &q_ref[row_idx * BERT_D + ho..row_idx * BERT_D + ho + BERT_HD];
                        let mut max_s = f32::NEG_INFINITY;
                        for tj in 0..w_len {
                            let kh = &k_ref[(w_start + tj) * BERT_D + ho..(w_start + tj) * BERT_D + ho + BERT_HD];
                            let sc = dot_f32(qh, kh) * 0.125;
                            sc_slice[tj] = sc;
                            if sc > max_s {
                                max_s = sc;
                            }
                        }
                        softmax_norm_f32(sc_slice, max_s);
                        let out_h = &mut dst_row[ho..ho + BERT_HD];
                        for (tj, &a) in sc_slice.iter().enumerate() {
                            let vh = &v_ref[(w_start + tj) * BERT_D + ho..(w_start + tj) * BERT_D + ho + BERT_HD];
                            axpy_f32(out_h, a, vh);
                        }
                    }
                };

                if total_rows >= 12 {
                    #[derive(Clone, Copy)]
                    struct SendAttnPtr(*mut f32);
                    unsafe impl Send for SendAttnPtr {}
                    unsafe impl Sync for SendAttnPtr {}
                    let attn_ptr = SendAttnPtr(scratch.attn_out.as_mut_ptr());
                    const ATTN_CHUNK: usize = 6;
                    let n_chunks = total_rows.div_ceil(ATTN_CHUNK);
                    par_for(n_chunks, |ci| {
                        let ap = attn_ptr;
                        let mut stack_scores = [0.0f32; BERT_SCRATCH_MAX_PACKED_ROWS];
                        let r0 = ci * ATTN_CHUNK;
                        let r1 = (r0 + ATTN_CHUNK).min(total_rows);
                        for ri in r0..r1 {
                            let dst_row = unsafe {
                                std::slice::from_raw_parts_mut(ap.0.add(ri * BERT_D), BERT_D)
                            };
                            compute_row(&mut stack_scores[..max_win], (ri, dst_row));
                        }
                    });
                } else {
                    let scores_buf = &mut scratch.attn_scores[..max_win];
                    for (ri, dst_row) in scratch.attn_out.chunks_exact_mut(BERT_D).enumerate() {
                        compute_row(scores_buf, (ri, dst_row));
                    }
                }
            }

            // Reuse `scratch.q` for attention output projection (`wo`)
            quantize_rows_into(&scratch.attn_out, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, &lyr.wo, &mut scratch.q);
            axpy_f32(&mut scratch.hidden, 1.0, &scratch.q);
            layer_norm_inplace(
                &mut scratch.hidden,
                self.f32s(lyr.attn_ln_w, BERT_D),
                self.f32s(lyr.attn_ln_b, BERT_D),
            );

            // Reuse `scratch.ffn_buf`, `scratch.quant_ffn`, and `scratch.q` for FFN (`ff1 -> GELU -> ff2`)
            quantize_rows_into(&scratch.hidden, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, &lyr.ff1, &mut scratch.ffn_buf);
            gelu_inplace(&mut scratch.ffn_buf);
            quantize_rows_into(&scratch.ffn_buf, BERT_FF, &mut scratch.quant_ffn);
            self.linear_into(&scratch.quant_ffn, &lyr.ff2, &mut scratch.q);
            axpy_f32(&mut scratch.hidden, 1.0, &scratch.q);
            layer_norm_inplace(
                &mut scratch.hidden,
                self.f32s(lyr.out_ln_w, BERT_D),
                self.f32s(lyr.out_ln_b, BERT_D),
            );
        }

        scratch.encode_passes += 1;
        scratch.record_watermark();
        total_rows
    }

    pub fn score_masked_batch(
        &self,
        jobs: &[(Vec<u16>, Vec<usize>, Vec<Vec<u16>>)],
    ) -> Vec<Vec<Vec<f32>>> {
        let mut scratch = BertScratch::new();
        self.score_masked_batch_with_scratch(jobs, &mut scratch)
    }

    /// Packed multi-window sparse MLM scoring reusing `BertScratch` (`<= 20 MiB`).
    pub fn score_masked_batch_with_scratch(
        &self,
        jobs: &[(Vec<u16>, Vec<usize>, Vec<Vec<u16>>)],
        scratch: &mut BertScratch,
    ) -> Vec<Vec<Vec<f32>>> {
        let BertHeadOff::Mlm {
            trans,
            ln_w,
            ln_b,
            decoder,
        } = &self.head
        else {
            return Vec::new();
        };
        if jobs.is_empty() {
            return Vec::new();
        }
        let dec_w = self.i8s(decoder.w_off, decoder.rows * BERT_D);
        let dec_s = self.f32s(decoder.s_off, decoder.rows);
        let dec_b = self.f32s(decoder.b_off, decoder.rows);

        let mut all_out = Vec::with_capacity(jobs.len());
        let mut idx = 0usize;
        while idx < jobs.len() {
            let mut end = idx;
            let mut packed_rows = 0usize;
            let mut packed_masks = 0usize;
            while end < jobs.len() && (end - idx) < 16 {
                let wlen = jobs[end].0.len().min(self.max_pos).min(BERT_SCRATCH_MAX_PACKED_ROWS);
                let mlen = jobs[end]
                    .1
                    .len()
                    .min(jobs[end].2.len())
                    .min(BERT_SCRATCH_MAX_PACKED_ROWS);
                if end > idx
                    && (packed_rows + wlen > BERT_SCRATCH_MAX_PACKED_ROWS
                        || packed_masks + mlen > BERT_SCRATCH_MAX_PACKED_ROWS)
                {
                    break;
                }
                packed_rows += wlen;
                packed_masks += mlen;
                end += 1;
            }
            let chunk = &jobs[idx..end];
            idx = end;

            let mut win_refs: [&[u16]; 16] = [&[]; 16];
            for (ci, j) in chunk.iter().enumerate() {
                win_refs[ci] = j.0.as_slice();
            }
            let total_rows = self.encode_packed_into(&win_refs[..chunk.len()], scratch);
            if total_rows == 0 {
                scratch.record_watermark();
                for _ in chunk {
                    all_out.push(Vec::new());
                }
                continue;
            }

            // Hardening ②: Pre-count & clamp `total_masks <= BERT_SCRATCH_MAX_PACKED_ROWS` (512)
            // BEFORE any `resize_exact_vec(&mut scratch.q, ...)` allocation!
            let mut job_valid_counts: [usize; 16] = [0; 16];
            let mut rem_mask_budget = BERT_SCRATCH_MAX_PACKED_ROWS;
            for (ji, job) in chunk.iter().enumerate() {
                let base = scratch.offsets[ji];
                let slen = scratch.offsets[ji + 1].saturating_sub(base);
                let pair_cap = job.1.len().min(job.2.len());
                let mut valid_n = 0usize;
                for &rel_pos in &job.1[..pair_cap] {
                    if valid_n >= rem_mask_budget {
                        break;
                    }
                    if rel_pos < slen {
                        valid_n += 1;
                    }
                }
                job_valid_counts[ji] = valid_n;
                rem_mask_budget -= valid_n;
            }
            let total_masks: usize = job_valid_counts[..chunk.len()].iter().sum();
            assert!(
                total_masks <= BERT_SCRATCH_MAX_PACKED_ROWS,
                "BertScratch total_masks={total_masks} exceeds hard limit {BERT_SCRATCH_MAX_PACKED_ROWS}"
            );
            if total_masks == 0 {
                scratch.record_watermark();
                for _ in chunk {
                    all_out.push(Vec::new());
                }
                continue;
            }

            // Reuse `scratch.q` for gathered `m_acts` and `scratch.k` for `t_out`
            resize_exact_vec(&mut scratch.q, total_masks * BERT_D);
            let mut cursor = 0usize;
            for (ji, job) in chunk.iter().enumerate() {
                let base = scratch.offsets[ji];
                let slen = scratch.offsets[ji + 1].saturating_sub(base);
                let pair_cap = job.1.len().min(job.2.len());
                let mut taken = 0usize;
                let need_n = job_valid_counts[ji];
                for &rel_pos in &job.1[..pair_cap] {
                    if taken >= need_n {
                        break;
                    }
                    if rel_pos < slen {
                        let row = base + rel_pos;
                        scratch.q[cursor * BERT_D..(cursor + 1) * BERT_D]
                            .copy_from_slice(&scratch.hidden[row * BERT_D..(row + 1) * BERT_D]);
                        cursor += 1;
                        taken += 1;
                    }
                }
            }

            quantize_rows_into(&scratch.q, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, trans, &mut scratch.k);
            gelu_inplace(&mut scratch.k);
            layer_norm_inplace(
                &mut scratch.k,
                self.f32s(*ln_w, BERT_D),
                self.f32s(*ln_b, BERT_D),
            );
            scratch.record_watermark();

            let mut q_row = [0i8; BERT_D];
            let mut q_scale = 1.0f32;
            let mut m_idx = 0usize;
            for (ji, job) in chunk.iter().enumerate() {
                let base = scratch.offsets[ji];
                let slen = scratch.offsets[ji + 1].saturating_sub(base);
                let pair_cap = job.1.len().min(job.2.len());
                let need_n = job_valid_counts[ji];
                let mut taken = 0usize;
                let mut job_scores = Vec::with_capacity(need_n);
                for (mi, cands) in job.2[..pair_cap].iter().enumerate() {
                    if taken >= need_n {
                        break;
                    }
                    if job.1[mi] >= slen {
                        continue;
                    }
                    quantize_one_row(
                        &scratch.k[m_idx * BERT_D..(m_idx + 1) * BERT_D],
                        &mut q_row,
                        &mut q_scale,
                    );
                    let mut scores = Vec::with_capacity(cands.len());
                    for &vid in cands {
                        let v = (vid as usize).min(decoder.rows.saturating_sub(1));
                        let w_row = &dec_w[v * BERT_D..(v + 1) * BERT_D];
                        let sum = dot_i8_1x1(&q_row, w_row);
                        scores.push((sum as f32) * q_scale * dec_s[v] + dec_b[v]);
                    }
                    job_scores.push(scores);
                    m_idx += 1;
                    taken += 1;
                }
                all_out.push(job_scores);
            }
        }
        all_out
    }

    /// 5-class punctuation prediction on `[CLS, t_0, ..., t_{n-1}]` -> returns `n` class IDs in `0..5`.
    pub fn predict_punc(&self, chunk_with_cls: &[u16]) -> Vec<usize> {
        let mut scratch = BertScratch::new();
        self.predict_punc_with_scratch(chunk_with_cls, &mut scratch)
    }

    pub fn predict_punc_with_scratch(
        &self,
        chunk_with_cls: &[u16],
        scratch: &mut BertScratch,
    ) -> Vec<usize> {
        let BertHeadOff::Punc { classifier } = &self.head else {
            return vec![0; chunk_with_cls.len().saturating_sub(1)];
        };
        if chunk_with_cls.len() <= 1 {
            return Vec::new();
        }
        let max_body = BERT_SCRATCH_MAX_PACKED_ROWS
            .min(self.max_pos)
            .saturating_sub(1)
            .max(1);
        let cls_tok = chunk_with_cls[0];
        let body = &chunk_with_cls[1..];

        if body.len() <= max_body {
            let single = [chunk_with_cls];
            let total_rows = self.encode_packed_into(&single, scratch);
            if total_rows <= 1 {
                return Vec::new();
            }
            let seq_body = &scratch.hidden[BERT_D..total_rows * BERT_D];
            quantize_rows_into(seq_body, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, classifier, &mut scratch.q);
            scratch.record_watermark();
            return scratch
                .q
                .chunks_exact(classifier.rows)
                .map(|row| {
                    let mut best_i = 0usize;
                    let mut best_v = f32::NEG_INFINITY;
                    for (i, &v) in row.iter().enumerate() {
                        if v > best_v {
                            best_v = v;
                            best_i = i;
                        }
                    }
                    best_i
                })
                .collect();
        }

        let mut out = Vec::with_capacity(body.len());
        let mut sub_buf = Vec::with_capacity(max_body + 1);
        for sub in body.chunks(max_body) {
            sub_buf.clear();
            sub_buf.push(cls_tok);
            sub_buf.extend_from_slice(sub);
            let single = [sub_buf.as_slice()];
            let total_rows = self.encode_packed_into(&single, scratch);
            if total_rows <= 1 {
                out.resize(out.len() + sub.len(), 0);
                continue;
            }
            let seq_body = &scratch.hidden[BERT_D..total_rows * BERT_D];
            quantize_rows_into(seq_body, BERT_D, &mut scratch.quant_act);
            self.linear_into(&scratch.quant_act, classifier, &mut scratch.q);
            scratch.record_watermark();
            for row in scratch.q.chunks_exact(classifier.rows) {
                let mut best_i = 0usize;
                let mut best_v = f32::NEG_INFINITY;
                for (i, &v) in row.iter().enumerate() {
                    if v > best_v {
                        best_v = v;
                        best_i = i;
                    }
                }
                out.push(best_i);
            }
        }
        out
    }

    /// Reference pre-`BertScratch` unbuffered encoder retained under `#[cfg(test)]`
    /// to verify bit-for-bit & token-for-token equivalence in regression tests.
    #[cfg(test)]
    pub fn encode_packed_unbuffered_reference(&self, windows: &[&[u16]]) -> (Vec<f32>, Vec<usize>) {
        let mut offsets = Vec::with_capacity(windows.len() + 1);
        offsets.push(0usize);
        for w in windows {
            let l = w.len().min(self.max_pos);
            offsets.push(offsets.last().copied().unwrap() + l);
        }
        let total_rows = *offsets.last().unwrap();
        if total_rows == 0 {
            return (Vec::new(), offsets);
        }
        let mut hidden = vec![0.0f32; total_rows * BERT_D];
        let w_u8 = &self.mmap[self.w_emb_off..self.w_emb_off + self.vocab_size * BERT_D];
        let p_u8 = &self.mmap[self.p_emb_off..self.p_emb_off + self.max_pos * BERT_D];
        let t_u8 = &self.mmap[self.t_emb_off..self.t_emb_off + BERT_D];
        for (wi, w) in windows.iter().enumerate() {
            let base = offsets[wi];
            let slen = offsets[wi + 1] - base;
            for (pos, &tid) in w[..slen].iter().enumerate() {
                let wid = (tid as usize).min(self.vocab_size - 1);
                let w_row = &w_u8[wid * BERT_D..(wid + 1) * BERT_D];
                let p_row = &p_u8[pos * BERT_D..(pos + 1) * BERT_D];
                let dst = &mut hidden[(base + pos) * BERT_D..(base + pos + 1) * BERT_D];
                for d in 0..BERT_D {
                    let wv = ((w_row[d] as f32) - self.w_emb_z) * self.w_emb_s;
                    let pv = ((p_row[d] as f32) - self.p_emb_z) * self.p_emb_s;
                    let tv = ((t_u8[d] as f32) - self.t_emb_z) * self.t_emb_s;
                    dst[d] = wv + pv + tv;
                }
            }
        }
        layer_norm_inplace(&mut hidden, self.f32s(self.emb_ln_w, BERT_D), self.f32s(self.emb_ln_b, BERT_D));
        let mut row_bounds = Vec::with_capacity(total_rows);
        let mut max_win = 0usize;
        for wi in 0..windows.len() {
            let s = offsets[wi];
            let l = offsets[wi + 1] - s;
            if l > max_win {
                max_win = l;
            }
            for _ in 0..l {
                row_bounds.push((s, l));
            }
        }
        let mut attn = vec![0.0f32; total_rows * BERT_D];
        let mut x_q = QuantAct::with_shape(total_rows, BERT_D);
        let mut ff_q = QuantAct::with_shape(total_rows, BERT_FF);
        let mut q = vec![0.0f32; total_rows * BERT_D];
        let mut k = vec![0.0f32; total_rows * BERT_D];
        let mut v = vec![0.0f32; total_rows * BERT_D];
        let mut attn_proj = vec![0.0f32; total_rows * BERT_D];
        let mut ff = vec![0.0f32; total_rows * BERT_FF];
        let mut ff_out = vec![0.0f32; total_rows * BERT_D];
        for lyr in &self.layers {
            quantize_rows_into(&hidden, BERT_D, &mut x_q);
            self.linear_into(&x_q, &lyr.wq, &mut q);
            self.linear_into(&x_q, &lyr.wk, &mut k);
            self.linear_into(&x_q, &lyr.wv, &mut v);
            attn.fill(0.0);
            let mut scores = vec![0.0f32; max_win];
            for (ri, dst_row) in attn.chunks_exact_mut(BERT_D).enumerate() {
                let (w_start, w_len) = row_bounds[ri];
                let sc_slice = &mut scores[..w_len];
                for h in 0..BERT_HEADS {
                    let ho = h * BERT_HD;
                    let qh = &q[ri * BERT_D + ho..ri * BERT_D + ho + BERT_HD];
                    let mut max_s = f32::NEG_INFINITY;
                    for tj in 0..w_len {
                        let kh = &k[(w_start + tj) * BERT_D + ho..(w_start + tj) * BERT_D + ho + BERT_HD];
                        let sc = dot_f32(qh, kh) * 0.125;
                        sc_slice[tj] = sc;
                        if sc > max_s {
                            max_s = sc;
                        }
                    }
                    softmax_norm_f32(sc_slice, max_s);
                    let out_h = &mut dst_row[ho..ho + BERT_HD];
                    for (tj, &a) in sc_slice.iter().enumerate() {
                        let vh = &v[(w_start + tj) * BERT_D + ho..(w_start + tj) * BERT_D + ho + BERT_HD];
                        axpy_f32(out_h, a, vh);
                    }
                }
            }
            quantize_rows_into(&attn, BERT_D, &mut x_q);
            self.linear_into(&x_q, &lyr.wo, &mut attn_proj);
            axpy_f32(&mut hidden, 1.0, &attn_proj);
            layer_norm_inplace(&mut hidden, self.f32s(lyr.attn_ln_w, BERT_D), self.f32s(lyr.attn_ln_b, BERT_D));
            quantize_rows_into(&hidden, BERT_D, &mut x_q);
            self.linear_into(&x_q, &lyr.ff1, &mut ff);
            gelu_inplace(&mut ff);
            quantize_rows_into(&ff, BERT_FF, &mut ff_q);
            self.linear_into(&ff_q, &lyr.ff2, &mut ff_out);
            axpy_f32(&mut hidden, 1.0, &ff_out);
            layer_norm_inplace(&mut hidden, self.f32s(lyr.out_ln_w, BERT_D), self.f32s(lyr.out_ln_b, BERT_D));
        }
        (hidden, offsets)
    }
}

fn layer_norm_one(row: &mut [f32], gamma: &[f32], beta: &[f32]) {
    let mean = row.iter().sum::<f32>() / (BERT_D as f32);
    let var = row
        .iter()
        .map(|&v| {
            let d = v - mean;
            d * d
        })
        .sum::<f32>()
        / (BERT_D as f32);
    let inv = 1.0 / (var + 1e-12).sqrt();
    for i in 0..BERT_D {
        row[i] = (row[i] - mean) * inv * gamma[i] + beta[i];
    }
}

#[inline]
fn layer_norm_inplace(x: &mut [f32], gamma: &[f32], beta: &[f32]) {
    simd_layer_norm_inplace(x, BERT_D, gamma, beta);
}

#[allow(dead_code)]
fn _unused_ln_stub(x: &mut [f32], gamma: &[f32], beta: &[f32]) {
    for row in x.chunks_exact_mut(BERT_D) {
        let mean = row.iter().sum::<f32>() / (BERT_D as f32);
        let var = row
            .iter()
            .map(|&v| {
                let d = v - mean;
                d * d
            })
            .sum::<f32>()
            / (BERT_D as f32);
        let inv = 1.0 / (var + 1e-12).sqrt();
        for i in 0..BERT_D {
            row[i] = (row[i] - mean) * inv * gamma[i] + beta[i];
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Full SpeechCleaner Pipeline (CohereCleanup + Lazy FireRedPunc)
// ---------------------------------------------------------------------------

struct TokSpan {
    char_pos: usize,
    text_lower: String,
    single_char: Option<char>,
}

fn tokenize_for_repair(chars: &[char]) -> Vec<TokSpan> {
    let mut out = Vec::new();
    let mut i = 0usize;
    let n = chars.len();
    while i < n {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_alphabetic() {
            let start = i;
            let mut s = String::new();
            while i < n && chars[i].is_ascii_alphabetic() {
                s.push(chars[i].to_ascii_lowercase());
                i += 1;
            }
            out.push(TokSpan {
                char_pos: start,
                single_char: if i - start == 1 { Some(chars[start]) } else { None },
                text_lower: s,
            });
        } else if ch.is_ascii_digit() {
            let start = i;
            let mut s = String::new();
            while i < n && chars[i].is_ascii_digit() {
                s.push(chars[i]);
                i += 1;
            }
            out.push(TokSpan {
                char_pos: start,
                single_char: if i - start == 1 { Some(chars[start]) } else { None },
                text_lower: s,
            });
        } else {
            out.push(TokSpan {
                char_pos: i,
                text_lower: ch.to_lowercase().to_string(),
                single_char: Some(ch),
            });
            i += 1;
        }
    }
    out
}

pub struct SpeechCleaner {
    lex: Arc<Lexicon>,
    mlm: Mutex<Option<Arc<BertModel>>>,
    punc_path: Option<PathBuf>,
    punc_model: Mutex<Option<Arc<BertModel>>>,
}

impl SpeechCleaner {
    pub fn load_stage4(
        lex_path: &Path,
        mlm_path: &Path,
        punc_path: Option<PathBuf>,
    ) -> Result<Self, String> {
        let lex = Lexicon::load(lex_path)?;
        let mlm = BertModel::load(mlm_path)?;
        Ok(Self {
            lex,
            mlm: Mutex::new(Some(mlm)),
            punc_path,
            punc_model: Mutex::new(None),
        })
    }

    pub fn release_stage4_mlm(&self) {
        if let Ok(mut g) = self.mlm.lock() {
            *g = None;
        }
    }

    pub fn release_stage5_punc(&self) {
        if let Ok(mut g) = self.punc_model.lock() {
            *g = None;
        }
    }

    fn ensure_punc(&self) -> Option<Arc<BertModel>> {
        let mut guard = self.punc_model.lock().ok()?;
        if let Some(m) = guard.as_ref() {
            return Some(m.clone());
        }
        let path = self.punc_path.as_ref()?;
        if !path.is_file() {
            return None;
        }
        let loaded = BertModel::load(path).ok()?;
        *guard = Some(loaded.clone());
        Some(loaded)
    }

    /// Packs non-interfering mask queries (separated by >= 7 unmasked tokens within a <= 49-token span)
    /// into shared BERT windows so a 20..45-token sentence does not re-encode duplicate context 8x.
    fn score_packed_mask_items(
        &self,
        mlm: &BertModel,
        ids: &[u16],
        items: &[(Vec<usize>, Vec<Vec<u16>>)],
        scratch: &mut BertScratch,
    ) -> Vec<Vec<Vec<f32>>> {
        if items.is_empty() {
            return Vec::new();
        }
        struct PackGroup {
            first_tok: usize,
            last_tok: usize,
            members: Vec<(usize, usize)>, // (orig_item_idx, mask_count)
            mask_toks: Vec<usize>,
            cand_lists: Vec<Vec<u16>>,
        }
        const MIN_UNMASKED_GAP: usize = 4;
        const MAX_SPAN_DIST: usize = 22;
        const CONTEXT_PAD: usize = 9;

        let mut groups: Vec<PackGroup> = Vec::new();
        for (item_idx, (toks, cands)) in items.iter().enumerate() {
            let f_tok = toks[0];
            let l_tok = *toks.last().unwrap();
            let mut placed = false;
            for g in &mut groups {
                if f_tok >= g.last_tok + MIN_UNMASKED_GAP + 1
                    && l_tok.saturating_sub(g.first_tok) <= MAX_SPAN_DIST
                {
                    g.last_tok = l_tok;
                    g.members.push((item_idx, toks.len()));
                    g.mask_toks.extend_from_slice(toks);
                    g.cand_lists.extend(cands.iter().cloned());
                    placed = true;
                    break;
                }
            }
            if !placed {
                groups.push(PackGroup {
                    first_tok: f_tok,
                    last_tok: l_tok,
                    members: vec![(item_idx, toks.len())],
                    mask_toks: toks.clone(),
                    cand_lists: cands.clone(),
                });
            }
        }

        let mut batch_jobs: Vec<(Vec<u16>, Vec<usize>, Vec<Vec<u16>>)> =
            Vec::with_capacity(groups.len());
        for g in &groups {
            let span_lo = g.first_tok.saturating_sub(CONTEXT_PAD);
            let span_hi = (g.last_tok + CONTEXT_PAD + 1).min(ids.len());
            let want_len = (span_hi - span_lo).max((2 * CONTEXT_PAD + 1).min(ids.len()));
            let start = span_lo.min(ids.len().saturating_sub(want_len));
            let end = (start + want_len).min(ids.len());
            let mut win = Vec::with_capacity(end - start + 2);
            win.push(self.lex.cls_id);
            win.extend_from_slice(&ids[start..end]);
            win.push(self.lex.sep_id);
            let mut rels = Vec::with_capacity(g.mask_toks.len());
            for &ti in &g.mask_toks {
                let rp = ti - start + 1;
                if rp >= 1 && rp < win.len() - 1 {
                    win[rp] = self.lex.mask_id;
                }
                rels.push(rp);
            }
            batch_jobs.push((win, rels, g.cand_lists.clone()));
        }

        let group_scores = mlm.score_masked_batch_with_scratch(&batch_jobs, scratch);
        let mut out: Vec<Vec<Vec<f32>>> = vec![Vec::new(); items.len()];
        for (g, g_sc) in groups.into_iter().zip(group_scores.into_iter()) {
            let mut cursor = 0usize;
            for (orig_idx, m_cnt) in g.members {
                out[orig_idx] = g_sc[cursor..cursor + m_cnt].to_vec();
                cursor += m_cnt;
            }
        }
        out
    }

    #[inline]
    fn eff_word_freq(&self, slice: &[char], overlay: Option<&VoiceLexiconOverlay>) -> u32 {
        let base = self.lex.word_freq(slice);
        match overlay {
            Some(ov) => base.max(ov.word_freq(slice)),
            None => base,
        }
    }

    fn eff_best_word_freq(
        &self,
        chars: &[char],
        pos: usize,
        overlay: Option<&VoiceLexiconOverlay>,
    ) -> u32 {
        let n_chars = chars.len();
        let mut best = 0u32;
        for n in 2..=5 {
            if n > n_chars {
                continue;
            }
            let start_lo = pos.saturating_sub(n - 1);
            let start_hi = pos.min(n_chars - n);
            for i in start_lo..=start_hi {
                let f = self.eff_word_freq(&chars[i..i + n], overlay);
                if f > best {
                    best = f;
                }
            }
        }
        best
    }

    #[inline]
    fn eff_is_known(
        &self,
        chars: &[char],
        pos: usize,
        overlay: Option<&VoiceLexiconOverlay>,
    ) -> bool {
        self.eff_best_word_freq(chars, pos, overlay) > 0
    }

    #[inline]
    fn eff_has_prefix2(
        &self,
        c0: char,
        c1: char,
        overlay: Option<&VoiceLexiconOverlay>,
    ) -> bool {
        self.lex.has_prefix2(c0, c1) || overlay.is_some_and(|ov| ov.has_prefix2(c0, c1))
    }

    fn merged_homo2(
        &self,
        c0: char,
        c1: char,
        v0_cur: u16,
        v1_cur: u16,
        overlay: Option<&VoiceLexiconOverlay>,
        require_overlay_hit: bool,
    ) -> Option<Vec<[u16; 4]>> {
        if v0_cur == self.lex.unk_id || v1_cur == self.lex.unk_id {
            return None;
        }
        let s0 = self.lex.sound_id(c0)? as u32;
        let s1 = self.lex.sound_id(c1)? as u32;
        let sig = (s0 << 16) | s1;
        let (u0, u1) = (c0 as u16, c1 as u16);

        let ov_list = overlay.and_then(|ov| ov.homo2.get(&sig));
        if require_overlay_hit && ov_list.is_none() {
            return None;
        }
        if ov_list.is_none() {
            let sub = self.lex.homo2_alternatives(c0, c1)?;
            if sub.len() < 2 {
                return None;
            }
            return Some(sub.to_vec());
        }

        let mut merged: Vec<[u16; 4]> = Vec::with_capacity(10);
        if let Some(base_sub) = self.lex.homo2_raw_by_sig(sig) {
            merged.extend_from_slice(base_sub);
        }
        if let Some(extra) = ov_list {
            for &it in extra {
                if !merged.iter().any(|x| x[0] == it[0] && x[1] == it[1]) {
                    merged.push(it);
                }
            }
        }
        if !merged.iter().any(|x| x[0] == u0 && x[1] == u1) {
            merged.push([u0, u1, v0_cur, v1_cur]);
        }
        if merged.len() >= 2 { Some(merged) } else { None }
    }

    fn apply_sound_phrase_overlay(&self, chars: &mut [char], ov: &VoiceLexiconOverlay) {
        if ov.sound_len_mask == 0 || chars.len() < 2 {
            return;
        }
        let n = chars.len();
        let sids: Vec<Option<usize>> = chars.iter().map(|&c| self.lex.sound_id(c)).collect();
        let mut p = 0usize;
        while p < n {
            if sids[p].is_none() {
                p += 1;
                continue;
            }
            let mut applied_len = 0usize;
            for len in (2..=6).rev() {
                if (ov.sound_len_mask & (1u8 << (len as u8))) == 0 || p + len > n {
                    continue;
                }
                if sids[p..p + len].iter().any(Option::is_none) {
                    continue;
                }
                let h = hash_sound_seq(&sids[p..p + len]);
                let Some(entry) = ov.sound_phrases.get(&h) else {
                    continue;
                };
                if entry.ambiguous || (entry.len as usize) != len {
                    continue;
                }
                if len == 2 && entry.tier < 2 {
                    continue;
                }
                let mut same = true;
                for k in 0..len {
                    if (chars[p + k] as u32) != (entry.chars[k] as u32) {
                        same = false;
                        break;
                    }
                }
                if same {
                    applied_len = len;
                    break;
                }
                let raw_slice = &chars[p..p + len];
                if entry.tier < 2 {
                    if len <= 5 && self.lex.word_freq(raw_slice) > 0 {
                        continue;
                    }
                    if len == 4
                        && self.lex.word_freq(&raw_slice[0..2]) >= 600
                        && self.lex.word_freq(&raw_slice[2..4]) >= 600
                    {
                        continue;
                    }
                    if len == 5
                        && ((self.lex.word_freq(&raw_slice[0..2]) >= 600
                            && self.lex.word_freq(&raw_slice[2..5]) >= 300)
                            || (self.lex.word_freq(&raw_slice[0..3]) >= 300
                                && self.lex.word_freq(&raw_slice[3..5]) >= 600))
                    {
                        continue;
                    }
                } else if len == 2 && self.lex.word_freq(raw_slice) >= 2_500 {
                    continue;
                }
                for k in 0..len {
                    if let Some(nc) = char::from_u32(entry.chars[k] as u32) {
                        chars[p + k] = nc;
                    }
                }
                applied_len = len;
                break;
            }
            p += applied_len.max(1);
        }
    }

    pub fn lex_ref(&self) -> &Lexicon {
        &self.lex
    }

    fn repair(&self, text: &str, scratch: &mut BertScratch) -> String {
        self.repair_with_overlay(text, None, scratch)
    }

    fn repair_with_overlay(
        &self,
        text: &str,
        overlay: Option<&VoiceLexiconOverlay>,
        scratch: &mut BertScratch,
    ) -> String {
        let mut chars: Vec<char> = text.chars().collect();
        if let Some(ov) = overlay {
            self.apply_sound_phrase_overlay(&mut chars, ov);
        }
        let tokens = tokenize_for_repair(&chars);
        if tokens.is_empty() {
            return chars.into_iter().collect();
        }
        let mut ids: Vec<u16> = tokens
            .iter()
            .map(|t| self.lex.token_id(&t.text_lower))
            .collect();

        let mut unk_np = HashSet::new();
        for (i, t) in tokens.iter().enumerate() {
            if let Some(ch) = t.single_char {
                if is_han(ch) && !is_protected(ch) && !self.eff_is_known(&chars, t.char_pos, overlay) {
                    unk_np.insert(i);
                }
            }
        }

        let mut pending = Vec::new();
        for i in 0..tokens.len() {
            if !unk_np.contains(&i) {
                continue;
            }
            let pos = tokens[i].char_pos;
            let ch = tokens[i].single_char.unwrap();
            let is_adj = (i > 0 && unk_np.contains(&(i - 1))) || unk_np.contains(&(i + 1));
            let has_pref = pos >= 2 && self.eff_has_prefix2(chars[pos - 2], chars[pos - 1], overlay);
            if is_adj || (has_pref && !"的了着过吗呢吧啊".contains(ch)) {
                pending.push((i, is_adj));
            }
        }

        // Pass 1: Single-char OOV phonetic scoring (batched across all pending OOV positions)
        if !pending.is_empty() {
            let mut proposals: Vec<(f32, usize, usize, Vec<(f32, char)>)> = Vec::new();
            let mut p1_meta: Vec<(usize, bool, Vec<(u16, char)>)> = Vec::with_capacity(pending.len());
            let mut p1_items: Vec<(Vec<usize>, Vec<Vec<u16>>)> = Vec::with_capacity(pending.len());
            for &(ti, is_adj) in &pending {
                let old_ch = tokens[ti].single_char.unwrap();
                let mut cand_buf = Vec::new();
                self.lex.phonetic_candidates(old_ch, &mut cand_buf);
                if cand_buf.is_empty() {
                    continue;
                }
                let mut query_vids = Vec::with_capacity(cand_buf.len() + 1);
                query_vids.push(ids[ti]);
                for &(vid, _) in &cand_buf {
                    query_vids.push(vid);
                }
                p1_items.push((vec![ti], vec![query_vids]));
                p1_meta.push((ti, is_adj, cand_buf));
            }
            let Some(mlm_arc) = self.mlm.lock().ok().and_then(|g| g.clone()) else { return chars.into_iter().collect(); };
            let p1_scores = self.score_packed_mask_items(&mlm_arc, &ids, &p1_items, scratch);
            for ((ti, is_adj, cand_buf), scores_vec) in p1_meta.into_iter().zip(p1_scores.into_iter()) {
                let thresh = if is_adj { 2.6f32 } else { 3.8f32 };
                let scores = &scores_vec[0];
                let old_sc = scores[0];
                let mut cands = Vec::new();
                let mut max_g = f32::NEG_INFINITY;
                for (k, &(_, new_ch)) in cand_buf.iter().enumerate() {
                    let gain = scores[k + 1] - old_sc;
                    if gain >= thresh {
                        if gain > max_g {
                            max_g = gain;
                        }
                        cands.push((gain, new_ch));
                    }
                }
                if !cands.is_empty() {
                    proposals.push((max_g, tokens[ti].char_pos, ti, cands));
                }
            }

            proposals.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
            for (_, pos, ti, cands) in proposals {
                if self.eff_is_known(&chars, pos, overlay) {
                    continue;
                }
                let orig = chars[pos];
                let mut valid: Vec<(f32, char)> = Vec::new();
                for (g, new_ch) in cands {
                    chars[pos] = new_ch;
                    let wf = self.eff_best_word_freq(&chars, pos, overlay);
                    if wf > 0 {
                        valid.push((g + 0.40 * ((wf as f32) + 1.0).log10(), new_ch));
                    }
                }
                chars[pos] = orig;
                if valid.len() == 1 {
                    let chosen = valid[0].1;
                    chars[pos] = chosen;
                    ids[ti] = self.lex.token_id(&chosen.to_string());
                } else if valid.len() > 1 {
                    valid.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
                    if valid[0].0 - valid[1].0 >= 1.5 {
                        let chosen = valid[0].1;
                        chars[pos] = chosen;
                        ids[ti] = self.lex.token_id(&chosen.to_string());
                    }
                }
            }
        }

        // Pass 2: 2-char valid compound homophone disambiguation ([MASK][MASK])
        let mut pos_to_tok = HashMap::with_capacity(tokens.len());
        for (ti, t) in tokens.iter().enumerate() {
            pos_to_tok.insert(t.char_pos, ti);
        }
        let mut p = 0usize;
        let n = chars.len();
        let mut span_jobs: Vec<(usize, char, char, Vec<[u16; 4]>, usize, usize)> = Vec::new();
        while p < n {
            let mut matched_len = 0usize;
            for l in [4usize, 3, 2] {
                if p + l <= n && self.eff_word_freq(&chars[p..p + l], overlay) > 0 {
                    matched_len = l;
                    break;
                }
            }
            if matched_len == 2 {
                let (c0, c1) = (chars[p], chars[p + 1]);
                if let (Some(&t0), Some(&t1)) = (pos_to_tok.get(&p), pos_to_tok.get(&(p + 1))) {
                    if let Some(alts) = self.merged_homo2(c0, c1, ids[t0], ids[t1], overlay, false) {
                        span_jobs.push((p, c0, c1, alts, t0, t1));
                    }
                }
            } else if matched_len == 0 && p + 2 <= n && overlay.is_some() {
                let (c0, c1) = (chars[p], chars[p + 1]);
                if is_han(c0)
                    && is_han(c1)
                    && !is_protected(c0)
                    && !is_protected(c1)
                    && let (Some(&t0), Some(&t1)) = (pos_to_tok.get(&p), pos_to_tok.get(&(p + 1)))
                    && let Some(alts) = self.merged_homo2(c0, c1, ids[t0], ids[t1], overlay, true)
                {
                    span_jobs.push((p, c0, c1, alts, t0, t1));
                    matched_len = 2;
                }
            }
            p += matched_len.max(1);
        }

        let p2_items: Vec<(Vec<usize>, Vec<Vec<u16>>)> = span_jobs
            .iter()
            .map(|(_, _, _, alts, t0, t1)| {
                let v0_list: Vec<u16> = alts.iter().map(|a| a[2]).collect();
                let v1_list: Vec<u16> = alts.iter().map(|a| a[3]).collect();
                (vec![*t0, *t1], vec![v0_list, v1_list])
            })
            .collect();
        let Some(mlm_arc2) = self.mlm.lock().ok().and_then(|g| g.clone()) else { return chars.into_iter().collect(); };
        let p2_scores = self.score_packed_mask_items(&mlm_arc2, &ids, &p2_items, scratch);

        for ((pos, c0_old, c1_old, alts, _, _), sc) in span_jobs.into_iter().zip(p2_scores.into_iter()) {
            let (s0, s1) = (&sc[0], &sc[1]);
            let mut old_score = 0.0f32;
            let mut ranked: Vec<(f32, u16, u16)> = Vec::with_capacity(alts.len());
            for (k, alt) in alts.iter().enumerate() {
                let tot = s0[k] + s1[k];
                if alt[0] == (c0_old as u16) && alt[1] == (c1_old as u16) {
                    old_score = tot;
                }
                ranked.push((tot, alt[0], alt[1]));
            }
            ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
            let (top_sc, top_u0, top_u1) = ranked[0];
            let second_sc = if ranked.len() > 1 { ranked[1].0 } else { -1.0e9 };
            if (top_u0 != (c0_old as u16) || top_u1 != (c1_old as u16))
                && (top_sc - old_score) >= 2.7
                && (top_sc - second_sc) >= 2.0
            {
                if let (Some(nc0), Some(nc1)) =
                    (char::from_u32(top_u0 as u32), char::from_u32(top_u1 as u32))
                {
                    chars[pos] = nc0;
                    chars[pos + 1] = nc1;
                }
            }
        }

        chars.into_iter().collect()
    }

    fn wordpiece<'a>(&self, word: &'a str) -> Vec<(String, &'a str)> {
        let lo = word.to_ascii_lowercase();
        if self.lex.contains_vocab(&lo) {
            return vec![(lo, word)];
        }
        let bytes = lo.as_bytes();
        let mut pieces = Vec::new();
        let mut start = 0usize;
        while start < bytes.len() {
            let mut end = bytes.len();
            let mut found = None;
            while start < end {
                let sub_lo = &lo[start..end];
                let cand = if start > 0 {
                    format!("##{sub_lo}")
                } else {
                    sub_lo.to_string()
                };
                if self.lex.contains_vocab(&cand) {
                    found = Some((cand, &word[start..end]));
                    break;
                }
                end -= 1;
            }
            let Some(pair) = found else {
                return vec![("[UNK]".to_string(), word)];
            };
            pieces.push(pair);
            start = end;
        }
        pieces
    }

    fn restore_punc_if_missing(&self, text: &str, scratch: &mut BertScratch) -> String {
        let raw = text.trim();
        if raw.chars().count() < 8 {
            return raw.to_string();
        }
        let tech_spans = find_tech_spans(raw);
        let in_tech = |byte_idx: usize| tech_spans.iter().any(|&(a, b)| a <= byte_idx && byte_idx < b);
        for (bi, ch) in raw.char_indices() {
            if !in_tech(bi) && CLAUSE_MARKS.contains(&ch) {
                return raw.to_string();
            }
        }
        let Some(punc_model) = self.ensure_punc() else {
            return raw.to_string();
        };

        // Build WordPiece units: (wp_tok, surface, allow_punc_after, is_ascii_alnum_end)
        let mut units: Vec<(String, String, bool, bool)> = Vec::new();
        let mut bi = 0usize;
        let bytes = raw.as_bytes();
        while bi < bytes.len() {
            if let Some(&(ta, tb)) = tech_spans.iter().find(|&&(a, _)| a == bi) {
                let lit = &raw[ta..tb];
                let mut flat: Vec<(String, String)> = Vec::new();
                let mut lj = 0usize;
                while lj < lit.len() {
                    let ch = lit[lj..].chars().next().unwrap();
                    if ch.is_ascii_alphanumeric() || ch == '\'' {
                        let s0 = lj;
                        while lj < lit.len() {
                            let c2 = lit[lj..].chars().next().unwrap();
                            if c2.is_ascii_alphanumeric() || c2 == '\'' {
                                lj += c2.len_utf8();
                            } else {
                                break;
                            }
                        }
                        for (wp, surf) in self.wordpiece(&lit[s0..lj]) {
                            flat.push((wp, surf.to_string()));
                        }
                    } else {
                        let cs = ch.to_string();
                        let wp = if self.lex.contains_vocab(&cs) {
                            cs.clone()
                        } else {
                            "[UNK]".to_string()
                        };
                        flat.push((wp, cs));
                        lj += ch.len_utf8();
                    }
                }
                let flen = flat.len();
                for (k, (wp, surf)) in flat.into_iter().enumerate() {
                    let ascii_end = surf.chars().last().is_some_and(|c| c.is_ascii_alphanumeric());
                    units.push((wp, surf, k + 1 == flen, ascii_end));
                }
                bi = tb;
                continue;
            }
            let ch = raw[bi..].chars().next().unwrap();
            if ch.is_whitespace() {
                bi += ch.len_utf8();
                continue;
            }
            if ch.is_ascii_alphanumeric() || ch == '\'' {
                let s0 = bi;
                while bi < bytes.len() {
                    let c2 = raw[bi..].chars().next().unwrap();
                    if !in_tech(bi) && (c2.is_ascii_alphanumeric() || c2 == '\'') {
                        bi += c2.len_utf8();
                    } else {
                        break;
                    }
                }
                let wps = self.wordpiece(&raw[s0..bi]);
                let wlen = wps.len();
                for (k, (wp, surf)) in wps.into_iter().enumerate() {
                    let last = k + 1 == wlen;
                    units.push((wp, surf.to_string(), last, last));
                }
                continue;
            }
            units.push((ch.to_lowercase().to_string(), ch.to_string(), true, false));
            bi += ch.len_utf8();
        }
        if units.is_empty() {
            return raw.to_string();
        }

        let ids: Vec<u16> = units.iter().map(|u| self.lex.token_id(&u.0)).collect();
        let mut preds = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let mut inp = Vec::with_capacity(chunk.len() + 1);
            inp.push(self.lex.cls_id);
            inp.extend_from_slice(chunk);
            preds.extend(punc_model.predict_punc_with_scratch(&inp, scratch));
        }

        let mut out = String::with_capacity(raw.len() + 32);
        for (idx, ((wp, surf, allow_punc, _), &p)) in units.iter().zip(preds.iter()).enumerate() {
            if idx > 0 {
                let prev_ascii = units[idx - 1].3;
                let prev_punc = if units[idx - 1].2 { preds[idx - 1] } else { 0 };
                if prev_punc == 0
                    && prev_ascii
                    && !wp.starts_with("##")
                    && surf.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
                {
                    out.push(' ');
                }
            }
            out.push_str(surf);
            if *allow_punc && p > 0 && p < PUNC_TAGS.len() {
                out.push_str(PUNC_TAGS[p]);
            }
        }
        if !out.chars().any(is_han) {
            out = out
                .replace('，', ", ")
                .replace('。', ".")
                .replace('？', "?")
                .replace('！', "!")
                .trim()
                .to_string();
        }
        out
    }

    pub fn repair_stage4(&self, text: &str) -> String {
        let mut scratch = BertScratch::new();
        self.repair_stage4_with_scratch(text, &mut scratch)
    }

    pub fn repair_stage4_with_scratch(&self, text: &str, scratch: &mut BertScratch) -> String {
        let _pool = enter_worker_pool(1);
        self.repair(text, scratch)
    }

    pub fn repair_stage4_with_overlay(
        &self,
        text: &str,
        overlay: Option<&VoiceLexiconOverlay>,
    ) -> String {
        let mut scratch = BertScratch::new();
        let _pool = enter_worker_pool(1);
        self.repair_with_overlay(text, overlay, &mut scratch)
    }

    pub fn repair_stage4_with_data_dir(&self, text: &str, data_dir: Option<&Path>) -> String {
        let mut scratch = BertScratch::new();
        self.repair_stage4_with_data_dir_and_scratch(text, data_dir, &mut scratch)
    }

    pub fn repair_stage4_with_data_dir_and_scratch(
        &self,
        text: &str,
        data_dir: Option<&Path>,
        scratch: &mut BertScratch,
    ) -> String {
        let _pool = enter_worker_pool(1);
        let ov = data_dir.and_then(|d| VoiceLexiconOverlay::load_for_data_dir(&self.lex, d));
        self.repair_with_overlay(text, ov.as_deref(), scratch)
    }

    pub fn punctuate_stage5(&self, repaired: &str, restore_punc: bool) -> String {
        let mut scratch = BertScratch::new();
        self.punctuate_stage5_with_scratch(repaired, restore_punc, &mut scratch)
    }

    pub fn punctuate_stage5_with_scratch(
        &self,
        repaired: &str,
        restore_punc: bool,
        scratch: &mut BertScratch,
    ) -> String {
        if !restore_punc {
            return strip_copular_echo(repaired).trim().to_string();
        }
        let _pool = enter_worker_pool(1);
        let seeded = self.restore_punc_if_missing(repaired, scratch);
        let puncted = punctuate_rules(&seeded);
        strip_copular_echo(&puncted)
    }

    pub fn clean(&self, text: &str) -> String {
        self.clean_with_options(text, true)
    }

    pub fn clean_with_options(&self, text: &str, restore_punc: bool) -> String {
        let mut scratch = BertScratch::new();
        let repaired = self.repair_stage4_with_scratch(text, &mut scratch);
        self.punctuate_stage5_with_scratch(&repaired, restore_punc, &mut scratch)
    }

    pub fn clean_with_scratch(
        &self,
        text: &str,
        restore_punc: bool,
        scratch: &mut BertScratch,
    ) -> String {
        let repaired = self.repair_stage4_with_scratch(text, scratch);
        self.punctuate_stage5_with_scratch(&repaired, restore_punc, scratch)
    }
}

// ---------------------------------------------------------------------------
// 4. Pure-Rust Rule Post-Processor (exact port of cohere_cleanup.py rules)
// ---------------------------------------------------------------------------

fn find_tech_spans(s: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let bytes = s.as_bytes();
    let n = bytes.len();
    let is_tok_ch = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b':' | b'+' | b'-' | b'@');
    let mut i = 0usize;
    while i < n {
        if bytes[i].is_ascii_alphanumeric() {
            let start = i;
            let mut sep_cnt = 0usize;
            while i < n && is_tok_ch(bytes[i]) {
                if matches!(bytes[i], b'.' | b'/' | b':' | b'+' | b'-' | b'@') {
                    sep_cnt += 1;
                }
                i += 1;
            }
            // Trim trailing punctuation dot/colon not followed by alnum
            let mut end = i;
            while end > start && !bytes[end - 1].is_ascii_alphanumeric() && bytes[end - 1] != b'/' {
                if matches!(bytes[end - 1], b'.' | b':' | b'-' | b'+') {
                    sep_cnt = sep_cnt.saturating_sub(1);
                }
                end -= 1;
            }
            if sep_cnt >= 1 && end > start + 2 {
                spans.push((start, end));
            }
        } else {
            i += 1;
        }
    }
    spans
}

fn starts_with_any(chars: &[char], prefixes: &[&str]) -> bool {
    for p in prefixes {
        let pc: Vec<char> = p.chars().collect();
        if chars.len() >= pc.len() && chars[..pc.len()] == pc[..] {
            return true;
        }
    }
    false
}

fn contains_any(s: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| s.contains(n))
}

fn punctuate_rules(text: &str) -> String {
    let trimmed = text.trim();
    if !trimmed.chars().any(is_han) {
        return trimmed.to_string();
    }
    let cvec: Vec<char> = trimmed.chars().collect();

    // 1. NEW_SENTENCE: (?<=[了吧呢啊的种])[,，](?=我|你|他|她|它|大家|咱们|但是|不过|然而|并不|后续|接下来)
    let mut stage1 = Vec::with_capacity(cvec.len());
    let next_starts = ["我", "你", "他", "她", "它", "大家", "咱们", "但是", "不过", "然而", "并不", "后续", "接下来"];
    let cond_open = ["如果", "要是", "只要", "假如", "除非", "即使", "等到", "因为", "虽然", "当"];
    let cond_close = ["就", "才", "也", "都", "那么", "但", "所以"];
    let pron_modal = [
        "我就会", "你就会", "他就会", "她就会", "它就会",
        "我们就会", "你们就会", "他们就会", "她们就会", "它们就会",
        "我才能", "你才能", "他才能", "我们才能",
        "我才会", "你才会", "他才会", "我们才会",
        "我也会", "你也会", "他也会", "我们也会",
        "我的话", "你的话", "他的话", "我们的话",
    ];

    for idx in 0..cvec.len() {
        let ch = cvec[idx];
        if (ch == ',' || ch == '，')
            && idx > 0
            && "了吧呢啊的种".contains(cvec[idx - 1])
            && starts_with_any(&cvec[idx + 1..], &next_starts)
        {
            let win_start = idx.saturating_sub(60);
            let prefix_str: String = cvec[win_start..idx].iter().collect();
            let last_clause = prefix_str
                .rsplit(|c| matches!(c, ',' | '，' | '。' | '？' | '！' | '?' | '!'))
                .next()
                .unwrap_or("");
            let mut keep_comma = false;
            for kw in &cond_open {
                if let Some(pos) = last_clause.find(kw) {
                    let after = &last_clause[pos + kw.len()..];
                    if !contains_any(after, &cond_close) {
                        keep_comma = true;
                        break;
                    }
                }
            }
            if !keep_comma && starts_with_any(&cvec[idx + 1..], &pron_modal) {
                keep_comma = true;
            }
            stage1.push(if keep_comma { ch } else { '。' });
        } else {
            stage1.push(ch);
        }
    }

    // 2. BREAK: (?<=[\u4e00-\u9fff])(?<![但因如当让请问据连跟和对给])(?=并且|而且|但是|否则|意思就是|我(们)?(认为|觉得|感觉|希望|建议))
    let break_heads = [
        "并且", "而且", "但是", "否则", "意思就是",
        "我认为", "我觉得", "我感觉", "我希望", "我建议",
        "我们认为", "我们觉得", "我们感觉", "我们希望", "我们建议",
    ];
    let mut stage2 = Vec::with_capacity(stage1.len() + 8);
    for idx in 0..stage1.len() {
        if idx > 0 {
            let prev = stage1[idx - 1];
            if is_han(prev)
                && !"但因如当让请问据连跟和对给".contains(prev)
                && starts_with_any(&stage1[idx..], &break_heads)
            {
                stage2.push('，');
            }
        }
        stage2.push(stage1[idx]);
    }

    let current: String = stage2.iter().collect();
    if current.is_empty()
        || current.ends_with(['？', '?', '！', '!', '…', '”', '」', '.', '：', ':'])
    {
        return current;
    }
    let stem = current.trim_end_matches(['。', '，', ',']);
    let last = stem
        .rsplit(['。', '？', '！', '?', '!', '，', ','])
        .next()
        .unwrap_or("");
    if !last.chars().any(is_han) {
        return current;
    }
    let indirect_prefixes = [
        "我们来看", "我们再看", "我们看", "我们来查", "我们查", "我们确认", "我们知道", "我们了解", "我们研究",
        "我来看", "我再看", "我看", "我查", "我确认", "我知道", "我了解", "我研究",
        "请确认一下", "帮我确认一下", "确认一下", "请核实一下", "帮我核实一下", "核实一下", "请检查一下", "帮我检查一下", "检查一下",
    ];
    let last_chars: Vec<char> = last.chars().collect();
    let is_indirect = starts_with_any(&last_chars, &indirect_prefixes);
    let is_question = last.ends_with('吗')
        || last.ends_with("是什")
        || last.ends_with("什么")
        || contains_any(
            last,
            &[
                "哪个", "哪里", "哪儿", "哪些", "哪种", "哪款", "哪家", "哪位",
                "为什么", "怎么样", "如何", "多少", "是否", "能不能", "可不可以",
                "会不会", "有没有", "好不好", "要不要", "行不行", "是不是",
            ],
        );
    format!("{stem}{}", if is_question && !is_indirect { '？' } else { '。' })
}

fn strip_copular_echo(text: &str) -> String {
    if !text.ends_with(['？', '?']) {
        return text.to_string();
    }
    let qmark = text.chars().last().unwrap();
    let body: Vec<char> = text[..text.len() - qmark.len_utf8()].chars().collect();
    let copulas = ["是不是", "是否是", "是否成为", "能否成为", "会不会是", "是否已经是", "是否还是", "是否仍然是"];
    let degs = ["最", "更", "比较"];
    for head_len in (2..=4).rev() {
        if body.len() <= head_len * 2 + 3 {
            continue;
        }
        let tail_head = &body[body.len() - head_len..];
        if !tail_head.iter().all(|&c| is_han(c)) || body[body.len() - head_len - 1] != '的' {
            continue;
        }
        let limit = body.len() - head_len;
        for pos in 0..limit.saturating_sub(head_len + 2) {
            if &body[pos..pos + head_len] == tail_head {
                let mid: String = body[pos + head_len..limit].iter().collect();
                if copulas.iter().any(|cp| {
                    mid.starts_with(cp) && degs.iter().any(|dg| mid[cp.len()..].starts_with(dg))
                }) {
                    let mut kept: String = body[..limit].iter().collect();
                    kept.push(qmark);
                    return kept;
                }
            }
        }
    }
    text.to_string()
}

// ---------------------------------------------------------------------------
// 5. C ABI
