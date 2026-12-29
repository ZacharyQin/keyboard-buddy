use crate::paths::{KBPaths, atomic_write_bytes, load_state};
use serde_json::{Value, json};
use std::ffi::{CString, c_char, c_int, c_void};
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const VOICE_SAMPLE_RATE: u32 = 16_000;
pub const VOICE_CHUNK_SAMPLES: usize = 512; // 32ms @ 16kHz
pub const VOICE_MAX_SECONDS: usize = 60;
pub const VOICE_MIN_DURATION_MS: u64 = 300;

const PA_STREAM_RECORD: c_int = 2;
const PA_SAMPLE_S16LE: c_int = 3;

#[repr(C)]
struct PaSampleSpec {
    format: c_int,
    rate: u32,
    channels: u8,
}

#[repr(C)]
struct PaBufferAttr {
    maxlength: u32,
    tlength: u32,
    prebuf: u32,
    minreq: u32,
    fragsize: u32,
}

type PaSimpleNewFn = unsafe extern "C" fn(
    server: *const c_char,
    name: *const c_char,
    dir: c_int,
    dev: *const c_char,
    stream_name: *const c_char,
    ss: *const PaSampleSpec,
    map: *const c_void,
    attr: *const PaBufferAttr,
    error: *mut c_int,
) -> *mut c_void;

type PaSimpleReadFn =
    unsafe extern "C" fn(s: *mut c_void, data: *mut c_void, bytes: usize, error: *mut c_int) -> c_int;

type PaSimpleFreeFn = unsafe extern "C" fn(s: *mut c_void);

struct PulseRecorder {
    lib_handle: *mut c_void,
    pa_handle: *mut c_void,
    read_fn: PaSimpleReadFn,
    free_fn: PaSimpleFreeFn,
}

impl PulseRecorder {
    fn open() -> Option<Self> {
        unsafe {
            let lib_name = CString::new("libpulse-simple.so.0").ok()?;
            let handle = libc::dlopen(lib_name.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if handle.is_null() {
                return None;
            }
            let sym_new = CString::new("pa_simple_new").ok()?;
            let sym_read = CString::new("pa_simple_read").ok()?;
            let sym_free = CString::new("pa_simple_free").ok()?;
            let p_new = libc::dlsym(handle, sym_new.as_ptr());
            let p_read = libc::dlsym(handle, sym_read.as_ptr());
            let p_free = libc::dlsym(handle, sym_free.as_ptr());
            if p_new.is_null() || p_read.is_null() || p_free.is_null() {
                libc::dlclose(handle);
                return None;
            }
            let new_fn: PaSimpleNewFn = std::mem::transmute(p_new);
            let read_fn: PaSimpleReadFn = std::mem::transmute(p_read);
            let free_fn: PaSimpleFreeFn = std::mem::transmute(p_free);

            let app_name = CString::new("Keyboard Buddy").ok()?;
            let stream_name = CString::new("Voice Dictation").ok()?;
            let spec = PaSampleSpec {
                format: PA_SAMPLE_S16LE,
                rate: VOICE_SAMPLE_RATE,
                channels: 1,
            };
            let attr = PaBufferAttr {
                maxlength: u32::MAX,
                tlength: u32::MAX,
                prebuf: u32::MAX,
                minreq: u32::MAX,
                fragsize: (VOICE_CHUNK_SAMPLES * 2) as u32,
            };
            let mut err: c_int = 0;
            let pa = new_fn(
                std::ptr::null(),
                app_name.as_ptr(),
                PA_STREAM_RECORD,
                std::ptr::null(),
                stream_name.as_ptr(),
                &spec,
                std::ptr::null(),
                &attr,
                &mut err,
            );
            if pa.is_null() {
                libc::dlclose(handle);
                return None;
            }
            Some(Self {
                lib_handle: handle,
                pa_handle: pa,
                read_fn,
                free_fn,
            })
        }
    }

    fn read_chunk(&mut self, dst: &mut [i16]) -> bool {
        let mut err: c_int = 0;
        let rc = unsafe {
            (self.read_fn)(
                self.pa_handle,
                dst.as_mut_ptr() as *mut c_void,
                std::mem::size_of_val(dst),
                &mut err,
            )
        };
        rc >= 0
    }
}

impl Drop for PulseRecorder {
    fn drop(&mut self) {
        unsafe {
            if !self.pa_handle.is_null() {
                (self.free_fn)(self.pa_handle);
                self.pa_handle = std::ptr::null_mut();
            }
            if !self.lib_handle.is_null() {
                libc::dlclose(self.lib_handle);
                self.lib_handle = std::ptr::null_mut();
            }
        }
    }
}


const OFFLINE_REQUIRED_FILES: [&str; 5] = [
    "libonnxruntime.so",
    "firered_stream_vad.aicv",
    "lexicon.aicl",
    "bert_mlm.aicb",
    "firered_punc.aicb",
];

fn is_regular_non_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_file() && !m.file_type().is_symlink())
        .unwrap_or(false)
}

pub fn offline_voice_bundle_dir(paths: &KBPaths) -> PathBuf {
    paths.bundles_dir().join("voice-zh-offline")
}

pub fn is_offline_voice_bundle_ready(paths: &KBPaths) -> bool {
    let dir = offline_voice_bundle_dir(paths);
    let Ok(dmeta) = fs::symlink_metadata(&dir) else {
        return false;
    };
    if !dmeta.file_type().is_dir() || dmeta.file_type().is_symlink() {
        return false;
    }
    for name in OFFLINE_REQUIRED_FILES {
        if !is_regular_non_symlink(&dir.join(name)) {
            return false;
        }
    }
    let para_sub = dir.join("paraformer");
    if fs::symlink_metadata(&para_sub)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return false;
    }
    let model_ok = is_regular_non_symlink(&para_sub.join("model.int8.onnx"))
        || is_regular_non_symlink(&dir.join("model.int8.onnx"))
        || is_regular_non_symlink(&para_sub.join("model.int8.ort"))
        || is_regular_non_symlink(&dir.join("model.int8.ort"));
    let tokens_ok =
        is_regular_non_symlink(&para_sub.join("tokens.txt")) || is_regular_non_symlink(&dir.join("tokens.txt"));
    model_ok && tokens_ok
}

pub const KB_VOICE_FLAG_SKIP_PUNC: u32 = 1 << 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoiceInputContext {
    Prose,
    Search,
    Literal,
    Browser,
}

impl VoiceInputContext {
    pub fn from_wire(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("search") => Self::Search,
            Some("literal") => Self::Literal,
            Some("browser") => Self::Browser,
            _ => Self::Prose,
        }
    }

    pub fn from_ibus_purpose(purpose: u32) -> Self {
        // IBusInputPurpose: DIGITS=2, NUMBER=3, PHONE=4, URL=5, EMAIL=6, NAME=7, TERMINAL=10
        match purpose {
            2..=6 | 10 => Self::Literal,
            7 => Self::Search,
            _ => Self::Prose,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prose => "prose",
            Self::Search => "search",
            Self::Literal => "literal",
            Self::Browser => "browser",
        }
    }

    pub fn skips_offline_punc(self) -> bool {
        matches!(self, Self::Search | Self::Literal)
    }
}

fn ends_with_ascii_initialism_dot(chars: &[char]) -> bool {
    let n = chars.len();
    n >= 4 && chars[n - 1] == '.' && chars[n - 2].is_ascii_alphabetic() && chars[n - 3] == '.'
}

fn is_cjk_char(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c) || ('\u{3400}'..='\u{4dbf}').contains(&c)
}

pub fn normalize_voice_text_for_context(raw: &str, ctx: VoiceInputContext) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    match ctx {
        VoiceInputContext::Prose => trimmed.to_string(),
        VoiceInputContext::Search => {
            let mut chars: Vec<char> = trimmed.chars().collect();
            while let Some(&first) = chars.first() {
                if first.is_whitespace()
                    || matches!(
                        first,
                        '。' | '？' | '！' | '，' | '、' | '；' | '：' | '…' | '?' | '!' | ',' | ';' | ':'
                    )
                {
                    chars.remove(0);
                } else {
                    break;
                }
            }
            while let Some(&last) = chars.last() {
                if last.is_whitespace()
                    || matches!(
                        last,
                        '。' | '？' | '！' | '，' | '、' | '；' | '：' | '…' | '?' | '!' | ',' | ';' | ':'
                    )
                {
                    chars.pop();
                } else if last == '.' && !ends_with_ascii_initialism_dot(&chars) {
                    chars.pop();
                } else {
                    break;
                }
            }
            let mut out = String::with_capacity(chars.len());
            let mut prev_space = false;
            for i in 0..chars.len() {
                let ch = chars[i];
                let prev = if i > 0 { Some(chars[i - 1]) } else { None };
                let next = chars.get(i + 1).copied();
                let is_thousands_comma = ch == ','
                    && prev.is_some_and(|c| c.is_ascii_digit())
                    && next.is_some_and(|c| c.is_ascii_digit());
                let is_pause_sep = !is_thousands_comma
                    && matches!(
                        ch,
                        '，' | '、' | '；' | '。' | '？' | '！' | '…' | ',' | ';' | '?' | '!'
                    );
                if ch.is_whitespace() || is_pause_sep {
                    if !out.is_empty() && !prev_space {
                        out.push(' ');
                        prev_space = true;
                    }
                } else {
                    out.push(ch);
                    prev_space = false;
                }
            }
            out.trim().to_string()
        }
        VoiceInputContext::Literal => {
            let mut chars: Vec<char> = trimmed.chars().collect();
            while let Some(&last) = chars.last() {
                if last.is_whitespace()
                    || matches!(
                        last,
                        '。' | '？' | '！' | '，' | '、' | '；' | '…' | '?' | '!' | ',' | ';'
                    )
                {
                    chars.pop();
                } else if last == '.' && !ends_with_ascii_initialism_dot(&chars) {
                    chars.pop();
                } else {
                    break;
                }
            }
            let mut out = String::with_capacity(chars.len());
            let mut prev_space = false;
            for i in 0..chars.len() {
                let ch = chars[i];
                let prev = if i > 0 { Some(chars[i - 1]) } else { None };
                let next = chars.get(i + 1).copied();
                if matches!(ch, '。' | '．')
                    && prev.is_some_and(|c| c.is_ascii_alphanumeric())
                    && next.is_some_and(|c| c.is_ascii_alphanumeric())
                {
                    out.push('.');
                    prev_space = false;
                } else if ch == '：'
                    && prev.is_some_and(|c| c.is_ascii_alphanumeric() || c == ']')
                {
                    out.push(':');
                    prev_space = false;
                } else if ch.is_whitespace()
                    || matches!(ch, '，' | '、' | '；' | '。' | '？' | '！' | '…')
                {
                    if !out.is_empty() && !prev_space {
                        out.push(' ');
                        prev_space = true;
                    }
                } else {
                    out.push(ch);
                    prev_space = false;
                }
            }
            out.trim().to_string()
        }
        VoiceInputContext::Browser => {
            let chars: Vec<char> = trimmed.chars().collect();
            let last = *chars.last().unwrap();
            let strip_last = last == '。' || (last == '.' && !ends_with_ascii_initialism_dot(&chars));
            if !strip_last {
                return trimmed.to_string();
            }
            let stem_chars = &chars[..chars.len() - 1];
            if stem_chars.is_empty() {
                return String::new();
            }
            let has_internal_clause = stem_chars.iter().any(|&c| {
                matches!(
                    c,
                    '，' | '、' | '；' | '。' | '？' | '！' | '：' | ',' | ';' | '?' | '!' | '\n' | '\r'
                )
            });
            if has_internal_clause {
                return trimmed.to_string();
            }
            let stem: String = stem_chars.iter().collect();
            let stem_trimmed = stem.trim();
            if stem_trimmed.chars().any(is_cjk_char) {
                let non_ws_len = stem_trimmed.chars().filter(|c| !c.is_whitespace()).count();
                let conversational_tail = stem_trimmed
                    .chars()
                    .last()
                    .is_some_and(|c| matches!(c, '吗' | '呢' | '吧' | '啊' | '呀' | '哦' | '嘛' | '了' | '的'));
                if non_ws_len <= 8 && !conversational_tail {
                    return stem_trimmed.to_string();
                }
            } else {
                let words = stem_trimmed.split_whitespace().count();
                if words <= 3 && stem_trimmed.len() <= 24 {
                    return stem_trimmed.to_string();
                }
            }
            trimmed.to_string()
        }
    }
}

pub fn is_dev_recording_allowed_by_env() -> bool {
    std::env::var("KB_ALLOW_DEV_RECORDING")
        .map(|v| v.trim() == "1")
        .unwrap_or(false)
}

/// Rewrites `state.json` under `.state.lock` to clamp `voice.devRecordingEnabled = false`.
pub fn reset_legacy_dev_recording_in_state_forced(paths: &KBPaths) -> bool {
    if !paths.state_file().is_file() {
        return false;
    }
    let cur = load_state(paths);
    let was_true = cur
        .get("voice")
        .and_then(Value::as_object)
        .and_then(|v| v.get("devRecordingEnabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !was_true {
        return false;
    }
    crate::paths::with_state_flock(paths, || {
        let mut st = load_state(paths);
        let need_fix = st
            .get("voice")
            .and_then(Value::as_object)
            .and_then(|v| v.get("devRecordingEnabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !need_fix {
            return Ok(false);
        }
        if let Some(vobj) = st.get_mut("voice").and_then(Value::as_object_mut) {
            vobj.insert("devRecordingEnabled".to_string(), Value::Bool(false));
        }
        let mut payload = serde_json::to_vec_pretty(&Value::Object(st))
            .map_err(|e| format!("Failed serializing state.json: {e}"))?;
        payload.push(b'\n');
        crate::paths::write_bytes_anchored_in_dir(&paths.data_dir, "state.json", &payload, 0o600)
            .map_err(|e| format!("Failed writing state.json: {e}"))?;
        Ok(true)
    })
    .unwrap_or(false)
}

pub fn reset_legacy_dev_recording_in_state(paths: &KBPaths) -> bool {
    if is_dev_recording_allowed_by_env() {
        return false;
    }
    reset_legacy_dev_recording_in_state_forced(paths)
}

#[derive(Clone, Debug)]
pub struct ResolvedVoiceConfig {
    pub enabled: bool,
    pub dev_recording_enabled: bool,
    pub mode: String,
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub language: String,
    pub api_key: String,
    pub hotword_prompt: String,
}

#[cfg(test)]
type VoiceFileReadHook = std::sync::Arc<dyn Fn(&Path) + Send + Sync>;

#[cfg(test)]
static VOICE_FILE_READ_HOOK: std::sync::Mutex<Option<VoiceFileReadHook>> = std::sync::Mutex::new(None);

#[cfg(test)]
pub fn set_voice_file_read_hook_for_test(hook: Option<VoiceFileReadHook>) {
    if let Ok(mut g) = VOICE_FILE_READ_HOOK.lock() {
        *g = hook;
    }
}

#[inline]
fn read_voice_regular_file_to_string(path: &Path) -> std::io::Result<String> {
    #[cfg(test)]
    {
        if let Ok(g) = VOICE_FILE_READ_HOOK.lock()
            && let Some(ref cb) = *g
        {
            cb(path);
        }
    }
    fs::read_to_string(path)
}

fn build_online_hotword_prompt(paths: &KBPaths, st: &serde_json::Map<String, Value>) -> String {
    const MAX_PROMPT_CHARS: usize = 220;
    let mut terms: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut cur_chars = 0usize;

    let push_term = |w_raw: &str,
                     terms: &mut Vec<String>,
                     seen: &mut std::collections::HashSet<String>,
                     cur_chars: &mut usize|
     -> bool {
        let w = w_raw.trim();
        let wc = w.chars().count();
        if !(2..=12).contains(&wc) || w.chars().any(|c| c.is_control()) {
            return true;
        }
        if seen.contains(w) {
            return true;
        }
        let add_chars = wc + if terms.is_empty() { 0 } else { 1 };
        if *cur_chars + add_chars > MAX_PROMPT_CHARS {
            return false;
        }
        seen.insert(w.to_string());
        terms.push(w.to_string());
        *cur_chars += add_chars;
        true
    };

    // 1. User explicit custom_phrase.txt entries first
    let cp_path = paths.custom_phrase_file();
    if cp_path.is_file()
        && let Ok(txt) = read_voice_regular_file_to_string(&cp_path)
    {
        for raw_ln in txt.lines() {
            let ln = raw_ln.trim();
            if ln.is_empty() || ln.starts_with('#') {
                continue;
            }
            if let Some(word) = ln.split('\t').next()
                && !push_term(word, &mut terms, &mut seen, &mut cur_chars)
            {
                return terms.join("、");
            }
        }
    }

    // 2. Enabled dict-addons (installed Steam games & curated Deck/slang packs)
    let mut enabled: Vec<String> = st
        .get("enabledAddons")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let rank = |id: &str| -> u8 {
        match id {
            "steam-local-library" => 0,
            "sogou-popular-current" => 1,
            "zhwiki-web-slang" => 2,
            "deck-tech-gaming" => 3,
            _ => 4,
        }
    };
    enabled.sort_by_key(|a| rank(a));

    for aid in &enabled {
        if !matches!(
            aid.as_str(),
            "steam-local-library" | "sogou-popular-current" | "zhwiki-web-slang" | "deck-tech-gaming"
        ) {
            continue;
        }
        let adir = paths.repos_dir().join(aid);
        let Ok(rd) = fs::read_dir(&adir) else { continue };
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
        let per_addon_cap = if aid == "steam-local-library" { 18usize } else { 10usize };
        let mut taken = 0usize;
        for df in dfs {
            let Ok(txt) = read_voice_regular_file_to_string(&df) else { continue };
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
                if let Some(word) = ln.split('\t').next() {
                    if !push_term(word, &mut terms, &mut seen, &mut cur_chars) {
                        return terms.join("、");
                    }
                    taken += 1;
                    if taken >= per_addon_cap {
                        break;
                    }
                }
            }
        }
    }

    terms.join("、")
}

impl ResolvedVoiceConfig {
    pub fn load(paths: &KBPaths, override_obj: Option<&serde_json::Map<String, Value>>) -> Self {
        let st = load_state(paths);
        let vobj = st.get("voice").and_then(Value::as_object);
        let pick_str = |key: &str, def: &str| -> String {
            if let Some(ov) = override_obj.and_then(|o| o.get(key)).and_then(Value::as_str) {
                return ov.trim().to_string();
            }
            if let Some(s) = vobj.and_then(|o| o.get(key)).and_then(Value::as_str) {
                return s.trim().to_string();
            }
            def.to_string()
        };

        let enabled = override_obj
            .and_then(|o| o.get("enabled"))
            .and_then(Value::as_bool)
            .or_else(|| vobj.and_then(|o| o.get("enabled")).and_then(Value::as_bool))
            .unwrap_or(true);

        let dev_recording_enabled = override_obj
            .and_then(|o| o.get("devRecordingEnabled"))
            .and_then(Value::as_bool)
            .or_else(|| vobj.and_then(|o| o.get("devRecordingEnabled")).and_then(Value::as_bool))
            .unwrap_or(false);

        let raw_provider = pick_str("provider", "openai_compat");
        let provider = match raw_provider.as_str() {
            "elevenlabs" => "elevenlabs".to_string(),
            _ => "openai_compat".to_string(),
        };

        let (def_url, def_model) = match provider.as_str() {
            "elevenlabs" => ("https://api.elevenlabs.io/v1", "scribe_v2"),
            _ => ("https://api.openai.com/v1", "gpt-4o-mini-transcribe"),
        };

        let mut base_url = pick_str("baseUrl", def_url);
        if base_url.is_empty() {
            base_url = def_url.to_string();
        }
        let mut model = pick_str("model", def_model);
        if model.is_empty() {
            model = def_model.to_string();
        }
        let language = pick_str("language", "");

        let mut api_key = if let Some(ov_k) = override_obj.and_then(|o| o.get("apiKey")).and_then(Value::as_str) {
            ov_k.trim().to_string()
        } else {
            String::new()
        };
        if api_key.is_empty() {
            api_key = read_non_symlink_voice_api_key(paths);
        }

        let offline_ready = is_offline_voice_bundle_ready(paths);
        let raw_mode = pick_str("mode", "");
        let mode = resolve_voice_mode_name(&raw_mode, offline_ready, !api_key.is_empty()).to_string();

        let hotword_prompt = build_online_hotword_prompt(paths, &st);

        Self {
            enabled,
            dev_recording_enabled,
            mode,
            provider,
            base_url,
            model,
            language,
            api_key,
            hotword_prompt,
        }
    }

    pub fn load_runtime(
        paths: &KBPaths,
        override_obj: Option<&serde_json::Map<String, Value>>,
    ) -> Self {
        let mut cfg = Self::load(paths, override_obj);
        if !is_dev_recording_allowed_by_env() {
            cfg.dev_recording_enabled = false;
        }
        cfg
    }

    pub fn is_engine_ready(&self, paths: &KBPaths) -> bool {
        compute_voice_engine_ready(
            &self.mode,
            is_offline_voice_bundle_ready(paths),
            !self.api_key.is_empty(),
            &self.base_url,
        )
    }
}

fn read_non_symlink_voice_api_key(paths: &KBPaths) -> String {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::io::FromRawFd;

    if fs::symlink_metadata(&paths.data_dir)
        .map(|m| !m.file_type().is_dir() || m.file_type().is_symlink())
        .unwrap_or(true)
    {
        return String::new();
    }
    let sec_path = paths.voice_secret_file();
    let Ok(meta) = fs::symlink_metadata(&sec_path) else {
        return String::new();
    };
    if !meta.file_type().is_file() || meta.file_type().is_symlink() {
        return String::new();
    }
    let Ok(c_path) = std::ffi::CString::new(sec_path.as_os_str().as_bytes()) else {
        return String::new();
    };
    let fd = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return String::new();
    }
    let mut file = unsafe { fs::File::from_raw_fd(fd) };
    let Ok(fmeta) = file.metadata() else {
        return String::new();
    };
    if !fmeta.file_type().is_file() || fmeta.len() > 64 * 1024 {
        return String::new();
    }
    let mut raw = String::new();
    if std::io::Read::read_to_string(&mut file, &mut raw).is_err() {
        return String::new();
    }
    serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.get("apiKey").and_then(Value::as_str).map(|s| s.trim().to_string()))
        .unwrap_or_default()
}

fn resolve_voice_mode_name(raw_mode: &str, offline_ready: bool, has_api_key: bool) -> &'static str {
    match raw_mode.trim() {
        "local" => "local",
        "online" => "online",
        _ if offline_ready => "local",
        _ if has_api_key => "online",
        _ => "local",
    }
}

fn compute_voice_engine_ready(
    mode: &str,
    offline_ready: bool,
    has_api_key: bool,
    base_url: &str,
) -> bool {
    if mode == "local" {
        offline_ready
    } else {
        let lower = base_url.trim().to_ascii_lowercase();
        has_api_key
            || (!lower.is_empty()
                && !lower.contains("api.openai.com")
                && !lower.contains("api.elevenlabs.io"))
    }
}

/// Zero-personal-content voice metadata probe for diagnostics (`B-02`):
/// - NEVER calls `build_online_hotword_prompt`, NEVER opens `custom_phrase.txt` or `.dict.yaml`.
/// - Rejects symlinked `voice-secret.json` via `O_NOFOLLOW` BEFORE reading, and derives
///   `has_api_key`, `mode`, and `engine_ready` from one unified source of truth.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceDiagnosticMetadata {
    pub enabled: bool,
    pub mode: &'static str,
    pub provider: &'static str,
    pub has_api_key: bool,
    pub offline_ready: bool,
    pub engine_ready: bool,
    pub dev_recording_enabled: bool,
}

impl VoiceDiagnosticMetadata {
    pub fn from_state_and_paths(paths: &KBPaths, st: &serde_json::Map<String, Value>) -> Self {
        let v_obj = st.get("voice").and_then(Value::as_object);
        let enabled = v_obj
            .and_then(|o| o.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let dev_recording_enabled = v_obj
            .and_then(|o| o.get("devRecordingEnabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let raw_prov = v_obj
            .and_then(|o| o.get("provider"))
            .and_then(Value::as_str)
            .unwrap_or("openai_compat")
            .trim();
        let provider = if raw_prov == "elevenlabs" {
            "elevenlabs"
        } else {
            "openai_compat"
        };
        let def_base = if provider == "elevenlabs" {
            "https://api.elevenlabs.io/v1"
        } else {
            "https://api.openai.com/v1"
        };
        let base_url = v_obj
            .and_then(|o| o.get("baseUrl"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(def_base);
        let api_key = read_non_symlink_voice_api_key(paths);
        let has_api_key = !api_key.is_empty();
        let offline_ready = is_offline_voice_bundle_ready(paths);
        let raw_mode = v_obj
            .and_then(|o| o.get("mode"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let mode = resolve_voice_mode_name(raw_mode, offline_ready, has_api_key);
        let engine_ready = compute_voice_engine_ready(mode, offline_ready, has_api_key, base_url);

        Self {
            enabled,
            mode,
            provider,
            has_api_key,
            offline_ready,
            engine_ready,
            dev_recording_enabled,
        }
    }
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 6 {
        return "••••••".to_string();
    }
    let head: String = chars[..3].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

/// Computes DC-removed perceptual speech RMS level (0..1) and 8 multi-bin speech-formant
/// Goertzel band energies (0..1) calibrated to Steam Deck PipeWire internal microphone levels.
pub fn compute_voice_spectrum(samples: &[i16]) -> (f32, [f32; 8]) {
    if samples.is_empty() {
        return (0.0, [0.0; 8]);
    }
    let n = samples.len() as f32;
    let mut sum = 0.0f32;
    for &s in samples {
        sum += (s as f32) / 32768.0;
    }
    let mean = sum / n;
    let mut sum_sq = 0.0f32;
    for &s in samples {
        let x = (s as f32) / 32768.0 - mean;
        sum_sq += x * x;
    }
    let rms = (sum_sq / n).sqrt();
    // SteamOS PipeWire RNNoise silence floor is ~0.0002; soft whisper ~0.005; normal-to-loud speech ~0.015..0.11.
    let noise_floor = 0.0018f32;
    let full_speech_rms = 0.110f32;
    if rms <= noise_floor {
        return (0.0, [0.0; 8]);
    }
    let gated = ((rms - noise_floor) / (full_speech_rms - noise_floor)).clamp(0.0, 1.0);
    let level = gated.powf(0.56);

    const BAND_FREQS: [f32; 8] = [140.0, 280.0, 520.0, 900.0, 1500.0, 2400.0, 3600.0, 5200.0];
    const BAND_GAINS: [f32; 8] = [1.0, 1.12, 1.28, 1.48, 1.78, 2.15, 2.60, 3.10];
    const SUB_RATIOS: [f32; 3] = [0.85, 1.0, 1.15];
    let sr = VOICE_SAMPLE_RATE as f32;
    let win_len = samples.len().min(512);
    let win_f = win_len as f32;

    let mut raw_mags = [0.0f32; 8];
    let mut max_mag = 0.0f32;
    for (bi, &center_freq) in BAND_FREQS.iter().enumerate() {
        let mut band_peak = 0.0f32;
        for &ratio in &SUB_RATIOS {
            let freq = (center_freq * ratio).min(7600.0);
            let omega = 2.0 * std::f32::consts::PI * freq / sr;
            let coeff = 2.0 * omega.cos();
            let mut s_prev = 0.0f32;
            let mut s_prev2 = 0.0f32;
            for (i, &raw) in samples.iter().take(win_len).enumerate() {
                let w = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * (i as f32) / win_f).cos());
                let x = ((raw as f32) / 32768.0 - mean) * w;
                let s = x + coeff * s_prev - s_prev2;
                s_prev2 = s_prev;
                s_prev = s;
            }
            let power = (s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2).max(0.0);
            let mag = (power.sqrt() / win_f.max(1.0)) * BAND_GAINS[bi];
            if mag > band_peak {
                band_peak = mag;
            }
        }
        raw_mags[bi] = band_peak;
        if band_peak > max_mag {
            max_mag = band_peak;
        }
    }

    let mut bands = [0.0f32; 8];
    if max_mag > 1e-6 {
        let sidelobe_gate = max_mag * 0.06;
        for bi in 0..8 {
            let rel = (raw_mags[bi] / max_mag).clamp(0.0, 1.0);
            let sidelobe_atten = if raw_mags[bi] < sidelobe_gate {
                (raw_mags[bi] / (sidelobe_gate + 1e-8)).powi(2)
            } else {
                1.0
            };
            let shape = (0.16 + 0.84 * rel.powf(0.72)) * sidelobe_atten;
            bands[bi] = (level * shape).clamp(0.0, 1.0);
        }
    }
    (level, bands)
}

/// Encodes mono 16-bit signed little-endian PCM samples into a standard 44-byte RIFF/WAVE buffer.
pub fn encode_wav_s16le_mono(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);
    let byte_rate = sample_rate * 2;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // AudioFormat = 1 (PCM)
    out.extend_from_slice(&1u16.to_le_bytes()); // NumChannels = 1
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // BlockAlign = 2
    out.extend_from_slice(&16u16.to_le_bytes()); // BitsPerSample = 16
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

fn sanitize_curl_config_val(s: &str) -> String {
    s.chars()
        .filter(|&c| c != '\r' && c != '\n' && c != '\0')
        .collect::<String>()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

fn redact_secret(msg: &str, key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.len() >= 4 && msg.contains(trimmed) {
        msg.replace(trimmed, "***")
    } else {
        msg.to_string()
    }
}

fn validate_http_base_url(url: &str) -> Result<String, String> {
    let u = url.trim().trim_end_matches('/').to_string();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err("Voice baseUrl must start with http:// or https://".to_string());
    }
    if u.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Voice baseUrl contains invalid whitespace or control characters".to_string());
    }
    Ok(u)
}

struct EphemeralWavFile {
    path: std::path::PathBuf,
}

impl EphemeralWavFile {
    fn create(dir: &Path, session_id: u64, wav_bytes: &[u8]) -> Result<Self, String> {
        fs::create_dir_all(dir).map_err(|e| format!("Failed to create runtime audio dir: {e}"))?;
        let pid = unsafe { libc::getpid() };
        let path = dir.join(format!(".kb-voice-{pid}-{session_id}.wav"));
        let mut f = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&path)
            .map_err(|e| format!("Failed to allocate ephemeral WAV buffer: {e}"))?;
        let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
        f.write_all(wav_bytes)
            .map_err(|e| format!("Failed writing WAV payload: {e}"))?;
        drop(f);
        Ok(Self { path })
    }
}

impl Drop for EphemeralWavFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub fn transcribe_wav_http(
    cfg: &ResolvedVoiceConfig,
    runtime_dir: &Path,
    session_id: u64,
    wav_bytes: &[u8],
) -> Result<String, String> {
    let base = validate_http_base_url(&cfg.base_url)?;
    let ephem = EphemeralWavFile::create(runtime_dir, session_id, wav_bytes)?;
    let wav_arg = format!(
        "file=@{};filename=speech.wav;type=audio/wav",
        ephem.path.to_string_lossy()
    );

    let endpoint = if cfg.provider == "elevenlabs" {
        format!("{base}/speech-to-text")
    } else {
        format!("{base}/audio/transcriptions")
    };

    // Pass URL and secret auth header via curl --config - over stdin so API keys NEVER appear in ps/cmdline
    // and NO Origin header is ever emitted (required by OpenAI-Compat / acme-speech CSRF guard).
    let mut curl_cfg = format!("url = \"{}\"\n", sanitize_curl_config_val(&endpoint));
    if !cfg.api_key.is_empty() {
        if cfg.provider == "elevenlabs" {
            curl_cfg.push_str(&format!(
                "header = \"xi-api-key: {}\"\n",
                sanitize_curl_config_val(&cfg.api_key)
            ));
        } else {
            curl_cfg.push_str(&format!(
                "header = \"Authorization: Bearer {}\"\n",
                sanitize_curl_config_val(&cfg.api_key)
            ));
        }
    }

    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("--connect-timeout")
        .arg("5")
        .arg("--max-time")
        .arg("25")
        .arg("-w")
        .arg("\n%{http_code}")
        .arg("-F")
        .arg(&wav_arg);

    if cfg.provider == "elevenlabs" {
        cmd.arg("-F").arg(format!("model_id={}", cfg.model));
        if !cfg.language.is_empty() {
            cmd.arg("-F").arg(format!("language_code={}", cfg.language));
        }
    } else {
        cmd.arg("-F").arg(format!("model={}", cfg.model));
        cmd.arg("-F").arg("response_format=json");
        if !cfg.language.is_empty() {
            cmd.arg("-F").arg(format!("language={}", cfg.language));
        }
        if !cfg.hotword_prompt.is_empty() {
            cmd.arg("-F").arg(format!("prompt={}", cfg.hotword_prompt));
        }
    }

    cmd.arg("--config")
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke system curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(curl_cfg.as_bytes());
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("curl wait error: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(redact_secret(
            &format!("Network request failed: {}", stderr.trim()),
            &cfg.api_key,
        ));
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let (body_str, code_str) = stdout.rsplit_once('\n').unwrap_or((&stdout, "000"));
    let http_code: u16 = code_str.trim().parse().unwrap_or(0);

    if !(200..300).contains(&http_code) {
        let err_detail = serde_json::from_str::<Value>(body_str)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .and_then(|e| e.get("message").or(Some(e)))
                    .and_then(|m| m.as_str().map(String::from))
                    .or_else(|| v.get("detail").and_then(|d| d.as_str().map(String::from)))
            })
            .unwrap_or_else(|| body_str.chars().take(160).collect());
        return Err(redact_secret(
            &format!("HTTP {http_code}: {}", err_detail.trim()),
            &cfg.api_key,
        ));
    }

    if let Ok(parsed) = serde_json::from_str::<Value>(body_str)
        && let Some(txt) = parsed.get("text").and_then(Value::as_str)
    {
        return Ok(txt.trim().to_string());
    }
    Ok(body_str.trim().to_string())
}

fn curl_get_models_once(probe_url: &str, provider: &str, api_key: &str) -> Result<(u16, String, u64), (u64, String)> {
    let mut curl_cfg = format!("url = \"{}\"\n", sanitize_curl_config_val(probe_url));
    if !api_key.is_empty() {
        if provider == "elevenlabs" {
            curl_cfg.push_str(&format!(
                "header = \"xi-api-key: {}\"\n",
                sanitize_curl_config_val(api_key)
            ));
        } else {
            curl_cfg.push_str(&format!(
                "header = \"Authorization: Bearer {}\"\n",
                sanitize_curl_config_val(api_key)
            ));
        }
    }

    let t0 = Instant::now();
    let mut child = Command::new("curl")
        .arg("-sS")
        .arg("--connect-timeout")
        .arg("4")
        .arg("--max-time")
        .arg("7")
        .arg("-w")
        .arg("\n%{http_code}")
        .arg("--config")
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| (0u64, format!("curl unavailable: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(curl_cfg.as_bytes());
    }
    let out = child
        .wait_with_output()
        .map_err(|e| (t0.elapsed().as_millis() as u64, format!("wait failed: {e}")))?;
    let latency_ms = t0.elapsed().as_millis() as u64;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let clean = redact_secret(stderr.trim(), api_key);
        return Err((
            latency_ms,
            if clean.is_empty() {
                "Connection failed".to_string()
            } else {
                clean
            },
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let (body_str, code_str) = stdout.rsplit_once('\n').unwrap_or((&stdout, "000"));
    let http_code: u16 = code_str.trim().parse().unwrap_or(0);
    Ok((http_code, body_str.to_string(), latency_ms))
}

pub fn test_voice_endpoint_http(cfg: &ResolvedVoiceConfig) -> Value {
    let base = match validate_http_base_url(&cfg.base_url) {
        Ok(u) => u,
        Err(e) => return json!({"ok": false, "status": 0, "latencyMs": 0, "message": e}),
    };
    // Probe `/models?kind=transcription` first on OpenAI-compatible gateways so gateways like OpenAI-Compat
    // (where ASR providers such as `acme-speech/*` use `unlisted=true` to stay out of chat model lists)
    // expose their transcription models directly; seamlessly fall back to `/models` if empty or unsupported.
    let primary_url = if cfg.provider == "elevenlabs" {
        format!("{base}/models")
    } else {
        format!("{base}/models?kind=transcription")
    };
    let (mut http_code, mut body_buf, mut latency_ms) =
        match curl_get_models_once(&primary_url, &cfg.provider, &cfg.api_key) {
            Ok(res) => res,
            Err((lat, msg)) => {
                return json!({
                    "ok": false,
                    "status": 0,
                    "latencyMs": lat,
                    "message": msg,
                });
            }
        };
    let mut ok = (200..300).contains(&http_code);
    let (mut models, mut total_remote_models) = if ok {
        parse_speech_models_payload(&cfg.provider, &body_buf)
    } else {
        (Vec::new(), 0usize)
    };
    if cfg.provider != "elevenlabs"
        && ((ok && models.is_empty()) || matches!(http_code, 400 | 404 | 422))
    {
        let fallback_url = format!("{base}/models");
        if let Ok((fb_code, fb_body, fb_lat)) =
            curl_get_models_once(&fallback_url, &cfg.provider, &cfg.api_key)
        {
            let fb_ok = (200..300).contains(&fb_code);
            if fb_ok {
                let (fb_models, fb_total) = parse_speech_models_payload(&cfg.provider, &fb_body);
                if !fb_models.is_empty() || !ok {
                    http_code = fb_code;
                    body_buf = fb_body;
                    latency_ms = fb_lat;
                    ok = fb_ok;
                    models = fb_models;
                    total_remote_models = fb_total;
                }
            }
        }
    }
    let body_str = body_buf.as_str();
    let msg = if ok {
        format!("HTTP {http_code} OK ({latency_ms} ms)")
    } else {
        let detail = serde_json::from_str::<Value>(body_str)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .and_then(|e| e.get("message").or(Some(e)))
                    .and_then(|m| m.as_str().map(String::from))
            })
            .unwrap_or_else(|| body_str.chars().take(100).collect());
        redact_secret(&format!("HTTP {http_code}: {}", detail.trim()), &cfg.api_key)
    };
    json!({
        "ok": ok,
        "status": http_code,
        "latencyMs": latency_ms,
        "message": msg,
        "models": models,
        "totalRemoteModels": total_remote_models,
    })
}

fn has_delimited_token(hay: &str, token: &str) -> bool {
    if hay == token {
        return true;
    }
    for sep in ['-', '_', '/', '.', ':', ' '] {
        let pfx = format!("{token}{sep}");
        let sfx = format!("{sep}{token}");
        if hay.starts_with(&pfx) || hay.ends_with(&sfx) || hay.contains(&format!("{sep}{token}{sep}")) {
            return true;
        }
        if hay.contains(&sfx) {
            return true;
        }
    }
    false
}

/// Extracts and filters audio-transcription / speech-to-text models from an OpenAI-compatible
/// (`/v1/models` `{"data":[...]}`) or ElevenLabs (`/v1/models` `[...]`) JSON payload.
pub fn parse_speech_models_payload(provider: &str, body_str: &str) -> (Vec<Value>, usize) {
    let parsed = match serde_json::from_str::<Value>(body_str) {
        Ok(v) => v,
        Err(_) => {
            if provider == "elevenlabs" {
                return (
                    vec![
                        json!({"id": "scribe_v2", "label": "scribe_v2", "audioTagged": true}),
                        json!({"id": "scribe_v1", "label": "scribe_v1", "audioTagged": true}),
                    ],
                    0,
                );
            }
            return (Vec::new(), 0);
        }
    };

    let arr_opt = parsed
        .as_array()
        .or_else(|| parsed.get("data").and_then(Value::as_array))
        .or_else(|| parsed.get("models").and_then(Value::as_array));

    let Some(items) = arr_opt else {
        return (Vec::new(), 0);
    };

    let total_count = items.len();
    let mut matched: Vec<Value> = Vec::new();
    let mut fallback_candidates: Vec<(String, String)> = Vec::new();
    let mut has_general_llm = false;
    let mut seen = std::collections::HashSet::<String>::new();

    for item in items {
        let id_raw = item
            .get("id")
            .or_else(|| item.get("model_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if id_raw.is_empty() || seen.contains(id_raw) {
            continue;
        }

        let id_lc = id_raw.to_ascii_lowercase();
        let owner_lc = item
            .get("owned_by")
            .or_else(|| item.get("provider"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let disp_name = item
            .get("displayName")
            .or_else(|| item.get("display_name"))
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();

        let type_tag_lc = [
            "kind",
            "type",
            "sub_type",
            "task",
            "mode",
            "category",
            "pipeline_tag",
        ]
            .iter()
            .filter_map(|k| item.get(*k).and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase();

        let can_stt = item
            .get("can_do_speech_to_text")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || item
                .get("supports_audio_transcription")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            || item
                .get("capabilities")
                .and_then(Value::as_object)
                .is_some_and(|caps| {
                    caps.get("audio_transcription").and_then(Value::as_bool).unwrap_or(false)
                        || caps.get("speech_to_text").and_then(Value::as_bool).unwrap_or(false)
                        || caps.get("stt").and_then(Value::as_bool).unwrap_or(false)
                });
        let can_tts_only = item
            .get("can_do_text_to_speech")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && !can_stt;

        // Exclude TTS, Embedding, Rerank, Image/Video, and Realtime Chat Audio models
        let explicitly_non_asr = can_tts_only
            || [
                "tts",
                "text-to-speech",
                "text_to_speech",
                "audio_speech",
                "embedding",
                "rerank",
                "image",
                "video",
                "moderation",
            ]
            .iter()
            .any(|bad| has_delimited_token(&type_tag_lc, bad) || has_delimited_token(&id_lc, bad))
            || [
                "cosyvoice",
                "kokoro",
                "melotts",
                "chattts",
                "fish-speech",
                "dall-e",
                "gpt-image",
                "sdxl",
                "flux",
                "realtime",
                "audio-preview",
            ]
            .iter()
            .any(|bad| id_lc.contains(bad));

        if explicitly_non_asr {
            continue;
        }

        if [
            "gpt-3",
            "gpt-4.",
            "gpt-4-",
            "gpt-4o-2",
            "gpt-5",
            "chatgpt",
            "claude",
            "deepseek",
            "gemini",
            "llama",
            "mistral",
            "glm-",
            "qwen2.",
            "qwen3-",
            "bge-",
            "jina-",
        ]
        .iter()
        .any(|llm| id_lc.contains(llm) && !id_lc.contains("transcribe") && !id_lc.contains("asr"))
        {
            has_general_llm = true;
        }

        let explicit_audio_meta = can_stt
            || [
                "audio_transcription",
                "speech-to-text",
                "speech_to_text",
                "automatic-speech-recognition",
                "transcription",
                "asr",
                "stt",
            ]
            .iter()
            .any(|tag| type_tag_lc.contains(tag));

        let id_or_owner_audio = [
            "transcribe",
            "whisper",
            "acme-speech",
            "speech-to-text",
            "speech_to_text",
            "scribe",
            "paraformer",
            "sensevoice",
            "funasr",
            "firered",
            "teleasr",
            "canary",
            "parakeet",
            "voxtral",
            "breeze-asr",
            "owsm",
        ]
        .iter()
        .any(|kw| id_lc.contains(kw) || owner_lc.contains(kw))
            || has_delimited_token(&id_lc, "asr")
            || has_delimited_token(&id_lc, "stt")
            || has_delimited_token(&owner_lc, "asr")
            || has_delimited_token(&owner_lc, "stt");

        let label = if !disp_name.is_empty() && !disp_name.eq_ignore_ascii_case(id_raw) {
            format!("{id_raw} ({disp_name})")
        } else {
            id_raw.to_string()
        };

        if explicit_audio_meta || id_or_owner_audio {
            seen.insert(id_raw.to_string());
            matched.push(json!({
                "id": id_raw,
                "label": label,
                "audioTagged": true,
            }));
        } else {
            fallback_candidates.push((id_raw.to_string(), label));
        }
    }

    if provider == "elevenlabs" {
        for std_scribe in ["scribe_v2", "scribe_v1"] {
            if !seen.contains(std_scribe) {
                seen.insert(std_scribe.to_string());
                matched.push(json!({
                    "id": std_scribe,
                    "label": std_scribe,
                    "audioTagged": true,
                }));
            }
        }
    } else if matched.is_empty() && !has_general_llm && (1..=16).contains(&total_count) {
        // Dedicated single-purpose ASR gateway (e.g. standalone Speaches / local sherpa server)
        for (fid, flabel) in fallback_candidates {
            if seen.insert(fid.clone()) {
                matched.push(json!({
                    "id": fid,
                    "label": flabel,
                    "audioTagged": false,
                }));
            }
        }
    }

    (matched, total_count)
}


pub const VOICE_DEV_MAX_FILES: usize = 500;
pub const VOICE_DEV_MAX_BYTES: u64 = 250 * 1024 * 1024;

pub fn record_dev_voice_utterance(
    paths: &KBPaths,
    cfg: &ResolvedVoiceConfig,
    session_id: u64,
    input_ctx: VoiceInputContext,
    audio_ms: u64,
    sample_count: usize,
    wav_bytes: &[u8],
    latency_ms: u64,
    outcome: &Result<String, String>,
) {
    if !cfg.dev_recording_enabled || wav_bytes.len() <= 44 {
        return;
    }
    let dir = paths.voice_dev_traces_dir();
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));

    // Enforce bounded disk ring (<= 500 WAVs, <= 250 MiB)
    if let Ok(rd) = fs::read_dir(&dir) {
        let mut wavs: Vec<(String, PathBuf, u64)> = rd
            .flatten()
            .filter_map(|ent| {
                let p = ent.path();
                let name = ent.file_name().to_string_lossy().into_owned();
                if name.starts_with("voice-") && name.ends_with(".wav") {
                    let sz = ent.metadata().map(|m| m.len()).unwrap_or(0);
                    Some((name, p, sz))
                } else {
                    None
                }
            })
            .collect();
        wavs.sort_by(|a, b| a.0.cmp(&b.0));
        let mut total_bytes: u64 = wavs.iter().map(|x| x.2).sum();
        let incoming = wav_bytes.len() as u64;
        let mut idx = 0usize;
        while idx < wavs.len()
            && (wavs.len().saturating_sub(idx) >= VOICE_DEV_MAX_FILES
                || total_bytes.saturating_add(incoming) > VOICE_DEV_MAX_BYTES)
        {
            let _ = fs::remove_file(&wavs[idx].1);
            total_bytes = total_bytes.saturating_sub(wavs[idx].2);
            idx += 1;
        }
    }

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let wav_name = format!("voice-{now_ms}-s{session_id}.wav");
    let wav_path = dir.join(&wav_name);
    if atomic_write_bytes(&wav_path, wav_bytes, 0o600).is_err() {
        return;
    }

    let (ok, text_val, err_val) = match outcome {
        Ok(txt) => (true, txt.as_str(), ""),
        Err(err) => (false, "", err.as_str()),
    };
    let (eff_provider, eff_model) = if cfg.mode == "local" {
        ("voice-zh-offline", "paraformer-zh-int8+bert+punc")
    } else {
        (cfg.provider.as_str(), cfg.model.as_str())
    };
    let entry = json!({
        "ts": now_ms,
        "sessionId": session_id,
        "inputContext": input_ctx.as_str(),
        "mode": cfg.mode,
        "provider": eff_provider,
        "model": eff_model,
        "durationMs": audio_ms,
        "samples": sample_count,
        "latencyMs": latency_ms,
        "ok": ok,
        "text": text_val,
        "error": redact_secret(err_val, &cfg.api_key),
        "wavFile": wav_name,
    });
    if let Ok(mut line) = serde_json::to_vec(&entry) {
        line.push(b'\n');
        let manifest_path = paths.voice_dev_manifest_file();
        if let Ok(mut f) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&manifest_path)
        {
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
            let _ = f.write_all(&line);
        }
    }
}

pub fn get_dev_voice_recording_stats(paths: &KBPaths) -> Value {
    let dir = paths.voice_dev_traces_dir();
    let mut wav_count = 0usize;
    let mut total_bytes = 0u64;
    if let Ok(rd) = fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if let Ok(meta) = fs::symlink_metadata(&p)
                && meta.file_type().is_file()
            {
                total_bytes = total_bytes.saturating_add(meta.len());
                if p.extension().and_then(|s| s.to_str()) == Some("wav") {
                    wav_count += 1;
                }
            }
        }
    }
    json!({
        "ok": true,
        "count": wav_count,
        "bytes": total_bytes,
        "maxCount": VOICE_DEV_MAX_FILES,
        "maxBytes": VOICE_DEV_MAX_BYTES,
        "dirPath": dir.to_string_lossy(),
    })
}

pub fn clear_dev_voice_recordings(paths: &KBPaths) -> Value {
    let dir = paths.voice_dev_traces_dir();
    if let Ok(meta) = fs::symlink_metadata(&dir)
        && !meta.file_type().is_symlink()
        && meta.file_type().is_dir()
    {
        let _ = fs::remove_dir_all(&dir);
    }
    json!({"ok": true})
}

pub const VOICE_MIN_DURATION_SAMPLES: usize =
    (VOICE_SAMPLE_RATE as usize * VOICE_MIN_DURATION_MS as usize) / 1000; // 4,800 samples (300ms @ 16kHz)
pub const VOICE_MAX_PCM_SAMPLES: usize = VOICE_SAMPLE_RATE as usize * VOICE_MAX_SECONDS; // 960,000
pub const VOICE_MAX_PCM_BYTES: usize = VOICE_MAX_PCM_SAMPLES * 2; // 1,920,000 B (60s @ 16kHz PCM16)
pub const VOICE_PREWARM_DELAY_MS: u64 = 300;
pub const VOICE_CANCEL_GRACE_MS: u64 = 1_500;
pub const VOICE_WORKER_IDLE_TIMEOUT_MS: i32 = 30_000;
pub const VOICE_TEST_DEFAULT_TIMEOUT_MS: u64 = 12_000;
pub const VOICE_DICTATION_DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const VOICE_CIRCUIT_WINDOW_SECS: u64 = 60;
pub const VOICE_CIRCUIT_MAX_CRASHES: usize = 2;
pub const VOICE_CIRCUIT_OPEN_CODE: &str = "VOICE_WORKER_CIRCUIT_OPEN";
pub const VOICE_WORKER_CRASH_CODE: &str = "VOICE_WORKER_CRASHED";
pub const VOICE_TEST_TIMEOUT_CODE: &str = "VOICE_TEST_TIMEOUT";
pub const VOICE_WORKER_TIMEOUT_CODE: &str = "VOICE_WORKER_TIMEOUT";

const MAX_SEQPACKET_FRAME_BYTES: usize = 131_072;
const OP_MASK_PREWARM: u8 = 1 << 0;
const OP_MASK_TRANSCRIBE: u8 = 1 << 1;

#[cfg(target_arch = "x86_64")]
const LINUX_SYS_CLOSE_RANGE: libc::c_long = 436;

/// Async-signal-safe descriptor allowlist used inside `pre_exec` right after `fork()`:
/// closes every descriptor `>= 3` except `keep_fd` via `SYS_close_range` (with bounded loop fallback).
unsafe fn close_fds_except_async_signal_safe(keep_fd: c_int) {
    #[cfg(target_arch = "x86_64")]
    {
        let mut ok = true;
        if keep_fd > 3 {
            let rc1 = unsafe {
                libc::syscall(
                    LINUX_SYS_CLOSE_RANGE,
                    3 as libc::c_uint,
                    (keep_fd - 1) as libc::c_uint,
                    0 as libc::c_uint,
                )
            };
            if rc1 != 0 {
                ok = false;
            }
        }
        let first_hi = if keep_fd >= 3 {
            (keep_fd as libc::c_uint).saturating_add(1)
        } else {
            3 as libc::c_uint
        };
        let rc2 = unsafe {
            libc::syscall(
                LINUX_SYS_CLOSE_RANGE,
                first_hi,
                libc::c_uint::MAX,
                0 as libc::c_uint,
            )
        };
        if rc2 == 0 && ok {
            return;
        }
    }
    for fd in 3..4096 {
        if fd != keep_fd {
            unsafe {
                let _ = libc::close(fd);
            }
        }
    }
}

/// Strict startup fd allowlist at `--voice-worker` entry BEFORE initializing any threads or ORT:
/// closes all `fd >= 3` except `keep_fd` via `SYS_close_range` AND `/proc/self/fd` verification scan.
pub fn sanitize_worker_fds_strict(keep_fd: c_int) {
    unsafe {
        close_fds_except_async_signal_safe(keep_fd);
    }
    if let Ok(rd) = fs::read_dir("/proc/self/fd") {
        let mut extra_fds: Vec<c_int> = Vec::new();
        for entry in rd.flatten() {
            if let Some(s) = entry.file_name().to_str()
                && let Ok(fd) = s.parse::<c_int>()
                && fd >= 3
                && fd != keep_fd
            {
                extra_fds.push(fd);
            }
        }
        for fd in extra_fds {
            unsafe {
                let _ = libc::close(fd);
            }
        }
    }
    if keep_fd >= 3 {
        unsafe {
            let fdflags = libc::fcntl(keep_fd, libc::F_GETFD);
            if fdflags >= 0 {
                let _ = libc::fcntl(keep_fd, libc::F_SETFD, fdflags | libc::FD_CLOEXEC);
            }
        }
    }
}

#[repr(C)]
union SeqpacketCmsgBuf {
    hdr: libc::cmsghdr,
    buf: [u8; 32],
}

fn configure_seqpacket_socket(fd: c_int) {
    unsafe {
        let buf_sz: c_int = 262_144;
        let _ = libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_SNDBUF,
            &buf_sz as *const c_int as *const c_void,
            std::mem::size_of::<c_int>() as libc::socklen_t,
        );
        let _ = libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_RCVBUF,
            &buf_sz as *const c_int as *const c_void,
            std::mem::size_of::<c_int>() as libc::socklen_t,
        );
    }
}

fn send_seqpacket_frame(sock_fd: c_int, json_val: &Value, attach_fd: Option<c_int>) -> Result<(), String> {
    if sock_fd < 0 {
        return Err("voice-worker IPC 通道已关闭".to_string());
    }
    let payload = serde_json::to_vec(json_val)
        .map_err(|e| format!("序列化 voice-worker 控制帧失败: {e}"))?;
    if payload.is_empty() || payload.len() > MAX_SEQPACKET_FRAME_BYTES {
        return Err(format!("voice-worker 控制帧大小越界: {} B", payload.len()));
    }
    let mut iov = libc::iovec {
        iov_base: payload.as_ptr() as *mut c_void,
        iov_len: payload.len(),
    };
    let mut cmsg_storage = SeqpacketCmsgBuf { buf: [0u8; 32] };
    let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
    msg.msg_iov = &mut iov;
    msg.msg_iovlen = 1;

    if let Some(fd_to_send) = attach_fd {
        unsafe {
            let space = libc::CMSG_SPACE(std::mem::size_of::<c_int>() as u32) as usize;
            if space > cmsg_storage.buf.len() {
                return Err("SCM_RIGHTS 缓冲区不足".to_string());
            }
            msg.msg_control = cmsg_storage.buf.as_mut_ptr() as *mut c_void;
            msg.msg_controllen = space;
            let cmsg = libc::CMSG_FIRSTHDR(&msg);
            if cmsg.is_null() {
                return Err("初始化 SCM_RIGHTS 头部失败".to_string());
            }
            (*cmsg).cmsg_level = libc::SOL_SOCKET;
            (*cmsg).cmsg_type = libc::SCM_RIGHTS;
            (*cmsg).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<c_int>() as u32) as usize;
            let data_ptr = libc::CMSG_DATA(cmsg) as *mut c_int;
            std::ptr::write_unaligned(data_ptr, fd_to_send);
        }
    }

    loop {
        let n = unsafe { libc::sendmsg(sock_fd, &msg, libc::MSG_NOSIGNAL) };
        if n >= 0 {
            if (n as usize) != payload.len() {
                return Err("voice-worker IPC 帧写入不完整".to_string());
            }
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        if err.kind() == std::io::ErrorKind::Interrupted {
            continue;
        }
        return Err(format!("发送 voice-worker IPC 帧失败: {err}"));
    }
}

enum RecvFrameOutcome {
    Eof,
    Message(Value, Option<std::os::unix::io::OwnedFd>),
    ProtocolError(String),
}

fn recv_seqpacket_frame(sock_fd: c_int) -> RecvFrameOutcome {
    use std::os::unix::io::{FromRawFd, OwnedFd};

    if sock_fd < 0 {
        return RecvFrameOutcome::Eof;
    }
    let mut buf = vec![0u8; MAX_SEQPACKET_FRAME_BYTES];
    let mut iov = libc::iovec {
        iov_base: buf.as_mut_ptr() as *mut c_void,
        iov_len: buf.len(),
    };
    let mut cmsg_storage = SeqpacketCmsgBuf { buf: [0u8; 32] };
    loop {
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = unsafe { cmsg_storage.buf.as_mut_ptr() as *mut c_void };
        msg.msg_controllen = unsafe { cmsg_storage.buf.len() };

        let n = unsafe { libc::recvmsg(sock_fd, &mut msg, libc::MSG_CMSG_CLOEXEC) };
        if n == 0 {
            return RecvFrameOutcome::Eof;
        }
        if n < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return RecvFrameOutcome::Eof;
        }

        let mut received_fd: Option<OwnedFd> = None;
        unsafe {
            let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
            while !cmsg.is_null() {
                if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                    let data_len = (*cmsg)
                        .cmsg_len
                        .saturating_sub(libc::CMSG_LEN(0) as usize);
                    let fd_count = data_len / std::mem::size_of::<c_int>();
                    let data_ptr = libc::CMSG_DATA(cmsg) as *const c_int;
                    for idx in 0..fd_count {
                        let raw_fd = std::ptr::read_unaligned(data_ptr.add(idx));
                        if raw_fd >= 0 {
                            if received_fd.is_none() {
                                received_fd = Some(OwnedFd::from_raw_fd(raw_fd));
                            } else {
                                libc::close(raw_fd);
                            }
                        }
                    }
                }
                cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
            }
        }

        if (msg.msg_flags & (libc::MSG_TRUNC | libc::MSG_CTRUNC)) != 0 {
            return RecvFrameOutcome::ProtocolError("voice-worker IPC 控制帧截断".to_string());
        }
        match serde_json::from_slice::<Value>(&buf[..n as usize]) {
            Ok(v) => return RecvFrameOutcome::Message(v, received_fd),
            Err(e) => {
                return RecvFrameOutcome::ProtocolError(format!(
                    "解析 voice-worker JSON 帧失败: {e}"
                ));
            }
        }
    }
}

fn create_pcm16_memfd(samples: &[i16]) -> Result<(std::os::unix::io::OwnedFd, usize), String> {
    use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd};

    if samples.len() > VOICE_MAX_PCM_SAMPLES {
        return Err(format!(
            "音频时长超出 60 秒上限 ({} samples > {})",
            samples.len(),
            VOICE_MAX_PCM_SAMPLES
        ));
    }
    let byte_len = samples.len() * 2;
    if byte_len > VOICE_MAX_PCM_BYTES {
        return Err(format!("PCM16 缓冲区超出硬上限: {byte_len} B"));
    }
    let name = CString::new("kb_voice_pcm").unwrap();
    let raw_fd = unsafe {
        libc::syscall(
            libc::SYS_memfd_create,
            name.as_ptr(),
            libc::MFD_CLOEXEC as libc::c_uint,
        ) as c_int
    };
    if raw_fd < 0 {
        return Err(format!(
            "创建音频匿名内存描述符 memfd 失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    let owned = unsafe { OwnedFd::from_raw_fd(raw_fd) };
    if byte_len > 0 {
        let raw_bytes =
            unsafe { std::slice::from_raw_parts(samples.as_ptr() as *const u8, byte_len) };
        let mut written = 0usize;
        while written < byte_len {
            let rc = unsafe {
                libc::write(
                    owned.as_raw_fd(),
                    raw_bytes[written..].as_ptr() as *const c_void,
                    byte_len - written,
                )
            };
            if rc < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(format!("写入音频 memfd 失败: {err}"));
            }
            if rc == 0 {
                return Err("写入音频 memfd 提前返回 0".to_string());
            }
            written += rc as usize;
        }
        unsafe {
            let _ = libc::lseek(owned.as_raw_fd(), 0, libc::SEEK_SET);
        }
    }
    Ok((owned, byte_len))
}

fn read_pcm16_from_memfd(
    fd: std::os::unix::io::OwnedFd,
    expected_bytes: usize,
) -> Result<Vec<i16>, String> {
    use std::os::unix::io::AsRawFd;

    if expected_bytes > VOICE_MAX_PCM_BYTES || expected_bytes % 2 != 0 {
        return Err(format!(
            "非法 PCM16 字节长度: {expected_bytes} (上限 {VOICE_MAX_PCM_BYTES})"
        ));
    }
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
        return Err(format!(
            "读取音频 memfd 元数据失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    if st.st_size < 0
        || (st.st_size as usize) != expected_bytes
        || (st.st_size as usize) > VOICE_MAX_PCM_BYTES
    {
        return Err(format!(
            "音频 memfd 长度不匹配: fstat={} expected={expected_bytes}",
            st.st_size
        ));
    }
    if expected_bytes == 0 {
        return Ok(Vec::new());
    }
    unsafe {
        let _ = libc::lseek(fd.as_raw_fd(), 0, libc::SEEK_SET);
    }
    let sample_len = expected_bytes / 2;
    let mut out = vec![0i16; sample_len];
    let dst_bytes =
        unsafe { std::slice::from_raw_parts_mut(out.as_mut_ptr() as *mut u8, expected_bytes) };
    let mut off = 0usize;
    while off < expected_bytes {
        let rc = unsafe {
            libc::read(
                fd.as_raw_fd(),
                dst_bytes[off..].as_mut_ptr() as *mut c_void,
                expected_bytes - off,
            )
        };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(format!("读取音频 memfd 失败: {err}"));
        }
        if rc == 0 {
            return Err("音频 memfd 提前 EOF".to_string());
        }
        off += rc as usize;
    }
    Ok(out)
}

pub fn compute_offline_bundle_fingerprint(bundle_dir: &Path) -> String {
    let mut acc = String::with_capacity(256);
    if let Ok(dm) = fs::symlink_metadata(bundle_dir) {
        use std::fmt::Write as _;
        let _ = write!(&mut acc, "dir:{}:{};", dm.dev(), dm.ino());
    }
    for rel in [
        "manifest.json",
        "libonnxruntime.so",
        "firered_stream_vad.aicv",
        "lexicon.aicl",
        "bert_mlm.aicb",
        "firered_punc.aicb",
        "paraformer/model.int8.ort",
        "paraformer/model.int8.onnx",
        "model.int8.ort",
        "model.int8.onnx",
        "paraformer/tokens.txt",
        "tokens.txt",
    ] {
        if let Ok(m) = fs::symlink_metadata(bundle_dir.join(rel))
            && m.file_type().is_file()
        {
            use std::fmt::Write as _;
            let _ = write!(
                &mut acc,
                "{rel}:{}:{}:{}:{};",
                m.ino(),
                m.len(),
                m.mtime(),
                m.mtime_nsec()
            );
        }
    }
    acc
}

enum SubprocessJob {
    Prewarm {
        request_id: u64,
        bundle_dir: PathBuf,
        fault_mode: Option<String>,
        cancel_flag: Arc<AtomicBool>,
    },
    Transcribe {
        request_id: u64,
        bundle_dir: PathBuf,
        pcm_fd: std::os::unix::io::OwnedFd,
        pcm_bytes: usize,
        skip_punc: bool,
        is_self_test: bool,
        fault_mode: Option<String>,
        cancel_flag: Arc<AtomicBool>,
    },
}

pub fn find_inherited_seqpacket_fd() -> Option<c_int> {
    for fd in 3..512 {
        unsafe {
            let mut stype: c_int = 0;
            let mut slen: libc::socklen_t = std::mem::size_of::<c_int>() as libc::socklen_t;
            if libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_TYPE,
                &mut stype as *mut c_int as *mut c_void,
                &mut slen,
            ) == 0
                && stype == libc::SOCK_SEQPACKET
            {
                let mut dom: c_int = 0;
                let mut dlen: libc::socklen_t = std::mem::size_of::<c_int>() as libc::socklen_t;
                if libc::getsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_DOMAIN,
                    &mut dom as *mut c_int as *mut c_void,
                    &mut dlen,
                ) == 0
                    && dom == libc::AF_UNIX
                {
                    return Some(fd);
                }
            }
        }
    }
    None
}

/// Entry point for `keyboard-buddy-core --voice-worker` subprocess.
pub fn run_voice_worker_from_env_or_fd(fd_arg: Option<c_int>) -> i32 {
    let sock_fd = fd_arg
        .or_else(|| {
            std::env::var("KB_VOICE_WORKER_FD")
                .ok()
                .and_then(|s| s.trim().parse::<c_int>().ok())
        })
        .or_else(find_inherited_seqpacket_fd)
        .unwrap_or(-1);
    if sock_fd < 0 {
        eprintln!("[keyboard-buddy-core --voice-worker] missing --worker-fd");
        return 2;
    }
    // B05.2: Immediately close ALL file descriptors >= 3 except `sock_fd` before spawning any thread!
    sanitize_worker_fds_strict(sock_fd);
    run_voice_worker_loop(sock_fd, VOICE_WORKER_IDLE_TIMEOUT_MS)
}

fn run_voice_worker_loop(sock_fd: c_int, mut idle_timeout_ms: i32) -> i32 {
    unsafe {
        let _ = libc::setpriority(libc::PRIO_PROCESS, 0, 5);
    }
    configure_seqpacket_socket(sock_fd);

    let worker_boot = Instant::now();
    let prewarm_slot: crate::offline_voice::ParaPrewarmSlot = Arc::new(Mutex::new(None));
    let send_mu = Arc::new(Mutex::new(sock_fd));
    let busy_count = Arc::new(AtomicU64::new(0));
    let last_idle_ms = Arc::new(AtomicU64::new(0));
    let shutdown_flag = Arc::new(AtomicBool::new(false));
    let cancel_map: Arc<Mutex<std::collections::HashMap<u64, Arc<AtomicBool>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));
    // B02.2: Strictly bounded capacity=1 channel inside `--voice-worker`!
    let (job_tx, job_rx) = std::sync::mpsc::sync_channel::<SubprocessJob>(1);

    let prewarm_for_exec = Arc::clone(&prewarm_slot);
    let send_for_exec = Arc::clone(&send_mu);
    let busy_for_exec = Arc::clone(&busy_count);
    let idle_ms_for_exec = Arc::clone(&last_idle_ms);
    let shutdown_for_exec = Arc::clone(&shutdown_flag);
    let cancel_map_for_exec = Arc::clone(&cancel_map);

    let send_reply = move |mu: &Mutex<c_int>, val: &Value| -> bool {
        if let Ok(g) = mu.lock()
            && *g >= 0
        {
            send_seqpacket_frame(*g, val, None).is_ok()
        } else {
            false
        }
    };

    let exec_handle = std::thread::spawn(move || {
        while let Ok(job) = job_rx.recv() {
            if shutdown_for_exec.load(Ordering::Acquire) {
                busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                break;
            }
            match job {
                SubprocessJob::Prewarm {
                    request_id,
                    bundle_dir,
                    fault_mode,
                    cancel_flag,
                } => {
                    if let Some(ref fm) = fault_mode {
                        match fm.as_str() {
                            "prewarm_crash_sigkill" => unsafe {
                                let _ = crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir);
                                libc::raise(libc::SIGKILL);
                            },
                            "prewarm_exit_nonzero" => {
                                std::process::exit(139);
                            }
                            "prewarm_mock_ok" | "mock_ok" | "crash_sigkill_self" | "exit_nonzero" | "hang_on_cancel" => {
                                let ok = crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir).is_ok();
                                let _ = send_reply(
                                    &send_for_exec,
                                    &json!({
                                        "type": "prewarm_done",
                                        "requestId": request_id,
                                        "ok": ok,
                                    }),
                                );
                                idle_ms_for_exec
                                    .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                                busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                                continue;
                            }
                            _ => {}
                        }
                    }

                    let res = crate::offline_voice::prewarm_para_in_slot(
                        &prewarm_for_exec,
                        &bundle_dir,
                        &cancel_flag,
                    );
                    if cancel_flag.load(Ordering::Acquire) {
                        crate::offline_voice::clear_prewarm_slot(&prewarm_for_exec);
                        let _ = send_reply(
                            &send_for_exec,
                            &json!({"type": "canceled", "requestId": request_id, "op": "prewarm"}),
                        );
                        if let Ok(mut cm) = cancel_map_for_exec.lock() {
                            cm.remove(&request_id);
                        }
                    } else {
                        let ok = res.as_ref().copied().unwrap_or(false);
                        let err_msg = res.err();
                        let _ = send_reply(
                            &send_for_exec,
                            &json!({
                                "type": "prewarm_done",
                                "requestId": request_id,
                                "ok": ok,
                                "error": err_msg,
                            }),
                        );
                    }
                    idle_ms_for_exec
                        .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                    busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                }
                SubprocessJob::Transcribe {
                    request_id,
                    bundle_dir,
                    pcm_fd,
                    pcm_bytes,
                    skip_punc,
                    is_self_test,
                    fault_mode,
                    cancel_flag,
                } => {
                    if let Some(ref fm) = fault_mode {
                        match fm.as_str() {
                            "crash_sigkill_self" => unsafe {
                                let _ = crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir);
                                libc::raise(libc::SIGKILL);
                            },
                            "exit_nonzero" => {
                                std::process::exit(139);
                            }
                            "bad_protocol" => {
                                if let Ok(g) = send_for_exec.lock()
                                    && *g >= 0
                                {
                                    let broken = b"{not-valid-json";
                                    unsafe {
                                        let _ = libc::send(
                                            *g,
                                            broken.as_ptr() as *const c_void,
                                            broken.len(),
                                            libc::MSG_NOSIGNAL,
                                        );
                                    }
                                }
                                std::process::exit(1);
                            }
                            "hang_on_cancel" => {
                                let _lease =
                                    crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir);
                                let _ = send_reply(
                                    &send_for_exec,
                                    &json!({
                                        "type": "telemetry",
                                        "requestId": request_id,
                                        "pipeline": {"runKind": if is_self_test { "self_test" } else { "dictation" }, "activeStage": 2, "released": false},
                                    }),
                                );
                                std::thread::sleep(Duration::from_secs(15));
                            }
                            "slow_mock_ok" => {
                                drop(pcm_fd);
                                let _lease =
                                    crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir);
                                for stg in 1..=3 {
                                    if cancel_flag.load(Ordering::Acquire) {
                                        break;
                                    }
                                    let _ = send_reply(
                                        &send_for_exec,
                                        &json!({
                                            "type": "telemetry",
                                            "requestId": request_id,
                                            "pipeline": {"runKind": if is_self_test { "self_test" } else { "dictation" }, "activeStage": stg, "released": false},
                                        }),
                                    );
                                    std::thread::sleep(Duration::from_millis(80));
                                }
                                let snap = json!({"runKind": if is_self_test { "self_test" } else { "dictation" }, "activeStage": 0, "released": true, "totalDurationMs": 240.0, "stages": []});
                                if cancel_flag.load(Ordering::Acquire) {
                                    let _ = send_reply(
                                        &send_for_exec,
                                        &json!({"type": "canceled", "requestId": request_id, "op": "transcribe"}),
                                    );
                                } else {
                                    let _ = send_reply(
                                        &send_for_exec,
                                        &json!({"type": "telemetry", "requestId": request_id, "pipeline": snap}),
                                    );
                                    let _ = send_reply(
                                        &send_for_exec,
                                        &json!({"type": "ok", "requestId": request_id, "text": "Steam Deck 异步自检通过", "pipeline": snap}),
                                    );
                                }
                                if let Ok(mut cm) = cancel_map_for_exec.lock() {
                                    cm.remove(&request_id);
                                }
                                idle_ms_for_exec
                                    .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                                busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                                continue;
                            }
                            "mock_ok" | "prewarm_mock_ok" => {
                                drop(pcm_fd);
                                let lease_res =
                                    crate::offline_voice::BundleLeaseGuard::acquire(&bundle_dir);
                                match lease_res {
                                    Err(e) => {
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({"type": "err", "requestId": request_id, "error": e}),
                                        );
                                    }
                                    Ok(_lease) => {
                                        let snap = json!({"runKind": if is_self_test { "self_test" } else { "dictation" }, "activeStage": 0, "released": true, "totalDurationMs": 5.0, "stages": []});
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({"type": "telemetry", "requestId": request_id, "pipeline": snap}),
                                        );
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({"type": "ok", "requestId": request_id, "text": "Steam Deck 离线恢复验证", "pipeline": snap}),
                                        );
                                    }
                                }
                                if let Ok(mut cm) = cancel_map_for_exec.lock() {
                                    cm.remove(&request_id);
                                }
                                idle_ms_for_exec
                                    .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                                busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                                continue;
                            }
                            _ => {}
                        }
                    }

                    if cancel_flag.load(Ordering::Acquire) {
                        drop(pcm_fd);
                        crate::offline_voice::clear_prewarm_slot(&prewarm_for_exec);
                        let _ = send_reply(
                            &send_for_exec,
                            &json!({"type": "canceled", "requestId": request_id, "op": "transcribe"}),
                        );
                        if let Ok(mut cm) = cancel_map_for_exec.lock() {
                            cm.remove(&request_id);
                        }
                        idle_ms_for_exec
                            .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                        busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                        continue;
                    }

                    let samples_res = read_pcm16_from_memfd(pcm_fd, pcm_bytes);
                    match samples_res {
                        Err(e) => {
                            crate::offline_voice::clear_prewarm_slot(&prewarm_for_exec);
                            let _ = send_reply(
                                &send_for_exec,
                                &json!({
                                    "type": "err",
                                    "requestId": request_id,
                                    "error": e,
                                }),
                            );
                        }
                        Ok(samples) => {
                            let send_telem_mu = Arc::clone(&send_for_exec);
                            let mut emit_stage = |snap: Value| {
                                if let Ok(g) = send_telem_mu.lock()
                                    && *g >= 0
                                {
                                    let _ = send_seqpacket_frame(
                                        *g,
                                        &json!({
                                            "type": "telemetry",
                                            "requestId": request_id,
                                            "pipeline": snap,
                                        }),
                                        None,
                                    );
                                }
                            };
                            let pipe_res =
                                crate::offline_voice::execute_offline_5stage_pipeline_cancellable(
                                    &bundle_dir,
                                    &prewarm_for_exec,
                                    &samples,
                                    skip_punc,
                                    is_self_test,
                                    Some(&cancel_flag),
                                    &mut emit_stage,
                                );
                            drop(samples);
                            crate::offline_voice::trim_heap_memory();

                            match pipe_res {
                                Ok((txt, snap)) => {
                                    if cancel_flag.load(Ordering::Acquire) {
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({"type": "canceled", "requestId": request_id, "op": "transcribe"}),
                                        );
                                    } else {
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({
                                                "type": "ok",
                                                "requestId": request_id,
                                                "text": txt,
                                                "pipeline": snap,
                                            }),
                                        );
                                    }
                                }
                                Err(err) => {
                                    crate::offline_voice::clear_prewarm_slot(&prewarm_for_exec);
                                    if err == crate::offline_voice::OFFLINE_CANCELED_ERR
                                        || cancel_flag.load(Ordering::Acquire)
                                    {
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({"type": "canceled", "requestId": request_id, "op": "transcribe"}),
                                        );
                                    } else {
                                        let _ = send_reply(
                                            &send_for_exec,
                                            &json!({
                                                "type": "err",
                                                "requestId": request_id,
                                                "error": err,
                                            }),
                                        );
                                    }
                                }
                            }
                        }
                    }

                    if let Ok(mut cm) = cancel_map_for_exec.lock() {
                        cm.remove(&request_id);
                    }
                    idle_ms_for_exec
                        .store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                    busy_for_exec.fetch_sub(1, Ordering::AcqRel);
                }
            }
        }
        crate::offline_voice::clear_prewarm_slot(&prewarm_for_exec);
        crate::offline_voice::trim_heap_memory();
    });

    let signal_worker_shutdown = || {
        shutdown_flag.store(true, Ordering::Release);
        if let Ok(cm) = cancel_map.lock() {
            for f in cm.values() {
                f.store(true, Ordering::Release);
            }
        }
    };

    let mut exit_code = 0i32;
    loop {
        let max_slice_ms = (idle_timeout_ms / 3).clamp(25, 250);
        let is_busy = busy_count.load(Ordering::Acquire) > 0;
        let wait_ms = if is_busy {
            last_idle_ms.store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
            max_slice_ms
        } else {
            let now_ms = worker_boot.elapsed().as_millis() as u64;
            let idle_since = last_idle_ms.load(Ordering::Acquire);
            let elapsed_idle = now_ms.saturating_sub(idle_since);
            if elapsed_idle >= (idle_timeout_ms as u64) {
                signal_worker_shutdown();
                break;
            }
            ((idle_timeout_ms as u64) - elapsed_idle).clamp(1, max_slice_ms as u64) as i32
        };

        let mut pfd = libc::pollfd {
            fd: sock_fd,
            events: libc::POLLIN | libc::POLLHUP | libc::POLLERR,
            revents: 0,
        };
        let prc = unsafe { libc::poll(&mut pfd, 1, wait_ms) };
        if prc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            exit_code = 1;
            signal_worker_shutdown();
            break;
        }
        if prc == 0 {
            if busy_count.load(Ordering::Acquire) > 0 {
                last_idle_ms.store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
            }
            continue;
        }

        match recv_seqpacket_frame(sock_fd) {
            RecvFrameOutcome::Eof => {
                signal_worker_shutdown();
                break;
            }
            RecvFrameOutcome::ProtocolError(_) => {
                exit_code = 2;
                signal_worker_shutdown();
                break;
            }
            RecvFrameOutcome::Message(msg, attached_fd) => {
                last_idle_ms.store(worker_boot.elapsed().as_millis() as u64, Ordering::Release);
                let cmd = msg.get("cmd").and_then(Value::as_str).unwrap_or("");
                let req_id = msg.get("requestId").and_then(Value::as_u64).unwrap_or(0);
                match cmd {
                    "init" => {
                        if let Some(ms) = msg.get("idleTimeoutMs").and_then(Value::as_i64)
                            && (50..=600_000).contains(&ms)
                        {
                            idle_timeout_ms = ms as i32;
                        }
                        if msg.get("faultMode").and_then(Value::as_str) == Some("idle_crash_nonzero") {
                            std::process::exit(134);
                        }
                    }
                    "shutdown" => {
                        signal_worker_shutdown();
                        break;
                    }
                    "cancel" => {
                        crate::offline_voice::clear_prewarm_slot(&prewarm_slot);
                        let mut found = false;
                        if let Ok(mut cm) = cancel_map.lock() {
                            if req_id == 0 {
                                for flag in cm.values() {
                                    flag.store(true, Ordering::Release);
                                    found = true;
                                }
                            } else if let Some(flag) = cm.get(&req_id) {
                                flag.store(true, Ordering::Release);
                                found = true;
                            } else {
                                cm.insert(req_id, Arc::new(AtomicBool::new(true)));
                            }
                        }
                        if !found && busy_count.load(Ordering::Acquire) == 0 {
                            if let Ok(g) = send_mu.lock()
                                && *g >= 0
                            {
                                let _ = send_seqpacket_frame(
                                    *g,
                                    &json!({"type": "canceled", "requestId": req_id, "op": "idle"}),
                                    None,
                                );
                            }
                        }
                    }
                    "prewarm" => {
                        if busy_count.load(Ordering::Acquire) > 0 {
                            if let Ok(g) = send_mu.lock()
                                && *g >= 0
                            {
                                let _ = send_seqpacket_frame(
                                    *g,
                                    &json!({"type": "prewarm_done", "requestId": req_id, "ok": false}),
                                    None,
                                );
                            }
                            continue;
                        }
                        let bdir = msg
                            .get("bundleDir")
                            .and_then(Value::as_str)
                            .map(PathBuf::from)
                            .unwrap_or_default();
                        let fault_mode = msg
                            .get("faultMode")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let cflag = if let Ok(mut cm) = cancel_map.lock() {
                            Arc::clone(
                                cm.entry(req_id)
                                    .or_insert_with(|| Arc::new(AtomicBool::new(false))),
                            )
                        } else {
                            Arc::new(AtomicBool::new(false))
                        };
                        busy_count.fetch_add(1, Ordering::AcqRel);
                        match job_tx.try_send(SubprocessJob::Prewarm {
                            request_id: req_id,
                            bundle_dir: bdir,
                            fault_mode,
                            cancel_flag: cflag,
                        }) {
                            Ok(()) => {}
                            Err(std::sync::mpsc::TrySendError::Full(_)) => {
                                busy_count.fetch_sub(1, Ordering::AcqRel);
                                if let Ok(g) = send_mu.lock()
                                    && *g >= 0
                                {
                                    let _ = send_seqpacket_frame(
                                        *g,
                                        &json!({"type": "prewarm_done", "requestId": req_id, "ok": false}),
                                        None,
                                    );
                                }
                            }
                            Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                                busy_count.fetch_sub(1, Ordering::AcqRel);
                                break;
                            }
                        }
                    }
                    "transcribe" => {
                        let Some(pcm_fd) = attached_fd else {
                            if let Ok(g) = send_mu.lock()
                                && *g >= 0
                            {
                                let _ = send_seqpacket_frame(
                                    *g,
                                    &json!({
                                        "type": "err",
                                        "requestId": req_id,
                                        "error": "缺少音频 memfd 描述符",
                                    }),
                                    None,
                                );
                            }
                            continue;
                        };
                        let bdir = msg
                            .get("bundleDir")
                            .and_then(Value::as_str)
                            .map(PathBuf::from)
                            .unwrap_or_default();
                        let pcm_bytes = msg.get("pcmBytes").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let skip_punc = msg.get("skipPunc").and_then(Value::as_bool).unwrap_or(false);
                        let is_self_test = msg
                            .get("isSelfTest")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let fault_mode = msg
                            .get("faultMode")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let cflag = if let Ok(mut cm) = cancel_map.lock() {
                            Arc::clone(
                                cm.entry(req_id)
                                    .or_insert_with(|| Arc::new(AtomicBool::new(false))),
                            )
                        } else {
                            Arc::new(AtomicBool::new(false))
                        };
                        busy_count.fetch_add(1, Ordering::AcqRel);
                        match job_tx.try_send(SubprocessJob::Transcribe {
                            request_id: req_id,
                            bundle_dir: bdir,
                            pcm_fd,
                            pcm_bytes,
                            skip_punc,
                            is_self_test,
                            fault_mode,
                            cancel_flag: cflag,
                        }) {
                            Ok(()) => {}
                            Err(std::sync::mpsc::TrySendError::Full(_)) => {
                                busy_count.fetch_sub(1, Ordering::AcqRel);
                                if let Ok(g) = send_mu.lock()
                                    && *g >= 0
                                {
                                    let _ = send_seqpacket_frame(
                                        *g,
                                        &json!({
                                            "type": "err",
                                            "requestId": req_id,
                                            "error": "voice-worker 有界队列已满",
                                        }),
                                        None,
                                    );
                                }
                            }
                            Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                                busy_count.fetch_sub(1, Ordering::AcqRel);
                                break;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    drop(job_tx);
    let _ = exec_handle.join();
    if let Ok(mut g) = send_mu.lock()
        && *g >= 0
    {
        unsafe {
            libc::close(*g);
        }
        *g = -1;
    }
    exit_code
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KillReason {
    CleanShutdown,
    UserCancelGraceTimeout,
    UserCancelSupersede,
    VoiceTestTimeout,
    DictationTimeout,
    ProtocolBreak,
}

#[derive(Clone, Debug)]
enum WorkerExecFailure {
    Canceled,
    Logical(String),
}

struct WorkerFlightState {
    in_flight_ops: std::collections::HashMap<u64, u8>,
    cancelling_reqs: std::collections::HashSet<u64>,
    user_canceled_reqs: std::collections::HashSet<u64>,
    telemetry: std::collections::VecDeque<(u64, Value)>,
    completed: std::collections::HashMap<u64, Result<(String, Value), WorkerExecFailure>>,
    peer_closed: bool,
    reaped_and_accounted: bool,
    protocol_error: Option<String>,
    abnormal_outcome: Option<(String, String, bool)>,
}

impl WorkerFlightState {
    fn add_op(&mut self, rid: u64, mask: u8) {
        let entry = self.in_flight_ops.entry(rid).or_insert(0);
        *entry |= mask;
    }

    fn clear_op(&mut self, rid: u64, mask: u8) {
        if let Some(cur) = self.in_flight_ops.get_mut(&rid) {
            *cur &= !mask;
            if *cur == 0 {
                self.in_flight_ops.remove(&rid);
                self.cancelling_reqs.remove(&rid);
            }
        } else {
            self.cancelling_reqs.remove(&rid);
        }
    }
}

struct WorkerConnection {
    generation: u64,
    pid: u32,
    bundle_fingerprint: String,
    sock_fd: c_int,
    write_open: Mutex<bool>,
    child_mu: Mutex<Option<std::process::Child>>,
    exit_status: Mutex<Option<std::process::ExitStatus>>,
    kill_reason: Mutex<Option<KillReason>>,
    accounted: AtomicBool,
    state_mu: Mutex<WorkerFlightState>,
    state_cv: std::sync::Condvar,
}

impl WorkerConnection {
    fn spawn(
        generation: u64,
        bundle_fingerprint: String,
        idle_timeout_ms: i32,
        init_fault_mode: Option<String>,
        circuit_mu: Arc<Mutex<CircuitBreakerState>>,
        conn_slot: Arc<Mutex<Option<Arc<WorkerConnection>>>>,
    ) -> Result<Arc<Self>, String> {
        use std::os::unix::process::CommandExt;

        static SPAWN_INHERIT_FD_LOCK: Mutex<()> = Mutex::new(());
        let _spawn_guard = SPAWN_INHERIT_FD_LOCK
            .lock()
            .map_err(|_| "voice-worker 进程派生锁异常".to_string())?;

        let mut fds = [-1i32; 2];
        let rc = unsafe {
            libc::socketpair(
                libc::AF_UNIX,
                libc::SOCK_SEQPACKET | libc::SOCK_CLOEXEC,
                0,
                fds.as_mut_ptr(),
            )
        };
        if rc != 0 {
            return Err(format!(
                "创建 voice-worker socketpair 失败: {}",
                std::io::Error::last_os_error()
            ));
        }
        let parent_fd = fds[0];
        let child_fd = fds[1];
        configure_seqpacket_socket(parent_fd);
        configure_seqpacket_socket(child_fd);

        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => {
                unsafe {
                    libc::close(parent_fd);
                    libc::close(child_fd);
                }
                return Err(format!("无法解析当前可执行文件路径: {e}"));
            }
        };

        let mut cmd = Command::new(&exe);
        let is_test_harness_bin = cfg!(test)
            && exe
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.starts_with("keyboard_buddy_core-"));
        if is_test_harness_bin {
            cmd.args([
                "--exact",
                "native_tests::__kb_voice_worker_entry_shim",
                "--nocapture",
                "--test-threads=1",
            ]);
        } else {
            cmd.args(["--voice-worker", "--worker-fd", &child_fd.to_string()]);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());

        // B05.2: Async-signal-safe `pre_exec` strictly closes every `fd >= 3` except `child_fd`
        // via `SYS_close_range` immediately after `fork()` and clears `FD_CLOEXEC` only on `child_fd`!
        unsafe {
            cmd.pre_exec(move || {
                close_fds_except_async_signal_safe(child_fd);
                let flags = libc::fcntl(child_fd, libc::F_GETFD);
                if flags < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::fcntl(child_fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let child = match cmd.spawn() {
            Ok(c) => {
                unsafe {
                    libc::close(child_fd);
                }
                if idle_timeout_ms != VOICE_WORKER_IDLE_TIMEOUT_MS
                    || init_fault_mode.as_deref() == Some("idle_crash_nonzero")
                {
                    let _ = send_seqpacket_frame(
                        parent_fd,
                        &json!({
                            "cmd": "init",
                            "idleTimeoutMs": idle_timeout_ms,
                            "faultMode": init_fault_mode,
                        }),
                        None,
                    );
                }
                c
            }
            Err(e) => {
                unsafe {
                    libc::close(parent_fd);
                    libc::close(child_fd);
                }
                return Err(format!("拉起 --voice-worker 子进程失败: {e}"));
            }
        };

        let pid = child.id();
        let conn = Arc::new(Self {
            generation,
            pid,
            bundle_fingerprint,
            sock_fd: parent_fd,
            write_open: Mutex::new(true),
            child_mu: Mutex::new(Some(child)),
            exit_status: Mutex::new(None),
            kill_reason: Mutex::new(None),
            accounted: AtomicBool::new(false),
            state_mu: Mutex::new(WorkerFlightState {
                in_flight_ops: std::collections::HashMap::new(),
                cancelling_reqs: std::collections::HashSet::new(),
                user_canceled_reqs: std::collections::HashSet::new(),
                telemetry: std::collections::VecDeque::new(),
                completed: std::collections::HashMap::new(),
                peer_closed: false,
                reaped_and_accounted: false,
                protocol_error: None,
                abnormal_outcome: None,
            }),
            state_cv: std::sync::Condvar::new(),
        });

        let rx_conn = Arc::clone(&conn);
        std::thread::spawn(move || {
            let mut saw_proto_break = false;
            loop {
                match recv_seqpacket_frame(rx_conn.sock_fd) {
                    RecvFrameOutcome::Eof => {
                        break;
                    }
                    RecvFrameOutcome::ProtocolError(pe) => {
                        saw_proto_break = true;
                        if let Ok(mut st) = rx_conn.state_mu.lock() {
                            st.protocol_error = Some(pe);
                        }
                        break;
                    }
                    RecvFrameOutcome::Message(msg, _fd) => {
                        let mtype = msg.get("type").and_then(Value::as_str).unwrap_or("");
                        let rid = msg.get("requestId").and_then(Value::as_u64).unwrap_or(0);
                        if let Ok(mut st) = rx_conn.state_mu.lock() {
                            match mtype {
                                "prewarm_done" => {
                                    st.clear_op(rid, OP_MASK_PREWARM);
                                    rx_conn.state_cv.notify_all();
                                }
                                "telemetry" => {
                                    if let Some(p) = msg.get("pipeline").cloned() {
                                        st.telemetry.push_back((rid, p));
                                        rx_conn.state_cv.notify_all();
                                    }
                                }
                                "ok" => {
                                    let txt = msg
                                        .get("text")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let pipe = msg.get("pipeline").cloned().unwrap_or(Value::Null);
                                    st.clear_op(rid, OP_MASK_PREWARM | OP_MASK_TRANSCRIBE);
                                    st.completed.insert(rid, Ok((txt, pipe)));
                                    rx_conn.state_cv.notify_all();
                                }
                                "err" => {
                                    let err = msg
                                        .get("error")
                                        .and_then(Value::as_str)
                                        .unwrap_or("本地离线语音识别失败")
                                        .to_string();
                                    st.clear_op(rid, OP_MASK_PREWARM | OP_MASK_TRANSCRIBE);
                                    st.completed
                                        .insert(rid, Err(WorkerExecFailure::Logical(err)));
                                    rx_conn.state_cv.notify_all();
                                }
                                "canceled" => {
                                    let op = msg
                                        .get("op")
                                        .and_then(Value::as_str)
                                        .unwrap_or("all");
                                    match op {
                                        "prewarm" => st.clear_op(rid, OP_MASK_PREWARM),
                                        "transcribe" => {
                                            st.clear_op(rid, OP_MASK_TRANSCRIBE);
                                            st.completed
                                                .entry(rid)
                                                .or_insert(Err(WorkerExecFailure::Canceled));
                                        }
                                        _ => {
                                            let had_tx = st
                                                .in_flight_ops
                                                .get(&rid)
                                                .copied()
                                                .unwrap_or(0)
                                                & OP_MASK_TRANSCRIBE
                                                != 0;
                                            st.clear_op(rid, OP_MASK_PREWARM | OP_MASK_TRANSCRIBE);
                                            if had_tx {
                                                st.completed
                                                    .entry(rid)
                                                    .or_insert(Err(WorkerExecFailure::Canceled));
                                            }
                                        }
                                    }
                                    rx_conn.state_cv.notify_all();
                                }
                                other => {
                                    saw_proto_break = true;
                                    st.protocol_error =
                                        Some(format!("未知 voice-worker 消息类型: {other}"));
                                    break;
                                }
                            }
                        }
                    }
                }
            }

            if let Ok(mut w) = rx_conn.write_open.lock() {
                *w = false;
            }
            if saw_proto_break {
                rx_conn.set_kill_reason_if_unset(KillReason::ProtocolBreak);
                rx_conn.kill_child_now();
            }

            // B04: Always deterministically reap Child (`waitpid`) within <= 300ms (escalating to SIGKILL + wait if stuck),
            // leaving 0 zombie processes even if no voice method is ever called again!
            let status = rx_conn.reap_with_deadline(Duration::from_millis(300));

            // Detach this generation from active supervisor slot before publishing final state.
            if let Ok(mut slot) = conn_slot.lock()
                && slot.as_ref().is_some_and(|c| c.generation == rx_conn.generation)
            {
                *slot = None;
            }

            // B03: Unified atomic once-per-generation circuit-breaker accounting across Prewarm, Transcribe, voice_test, and Idle!
            rx_conn.account_exit_once(status, &circuit_mu);

            unsafe {
                libc::close(rx_conn.sock_fd);
            }
            if let Ok(mut st) = rx_conn.state_mu.lock() {
                st.cancelling_reqs.clear();
                st.peer_closed = true;
                st.reaped_and_accounted = true;
                rx_conn.state_cv.notify_all();
            }
        });

        Ok(conn)
    }

    fn set_kill_reason_if_unset(&self, reason: KillReason) {
        if let Ok(mut kr) = self.kill_reason.lock()
            && kr.is_none()
        {
            *kr = Some(reason);
        }
    }

    fn account_exit_once(
        &self,
        status: Option<std::process::ExitStatus>,
        circuit_mu: &Mutex<CircuitBreakerState>,
    ) {
        use std::os::unix::process::ExitStatusExt;

        if self.accounted.swap(true, Ordering::AcqRel) {
            return;
        }
        let kr = self.kill_reason.lock().ok().and_then(|g| *g);
        let (had_uncanceled_work, proto_err) = if let Ok(st) = self.state_mu.lock() {
            let uncanceled = st
                .in_flight_ops
                .keys()
                .any(|rid| !st.user_canceled_reqs.contains(rid));
            (uncanceled, st.protocol_error.clone())
        } else {
            (false, None)
        };

        let abnormal_detail: Option<String> = match kr {
            Some(KillReason::UserCancelGraceTimeout | KillReason::UserCancelSupersede) => {
                if proto_err.is_some() {
                    Some(describe_exit_status(status, proto_err.as_deref()))
                } else if let Some(st) = status
                    && !st.success()
                    && st.signal() != Some(libc::SIGKILL)
                {
                    Some(describe_exit_status(Some(st), None))
                } else {
                    None
                }
            }
            Some(KillReason::CleanShutdown) => {
                // B03: Even when tagged `CleanShutdown`, ONLY exempt genuine clean `exit(0)` (`status.success()`)!
                // Any crash signal, non-zero exit code, protocol break, or uncanceled in-flight drop MUST count!
                if proto_err.is_some() {
                    Some(describe_exit_status(status, proto_err.as_deref()))
                } else if status.and_then(|s| s.signal()).is_some() {
                    Some(describe_exit_status(status, None))
                } else if !status.is_some_and(|s| s.success()) {
                    Some(describe_exit_status(status, None))
                } else if had_uncanceled_work {
                    Some("在途推理或预热未完成时子进程提前关闭通道".to_string())
                } else {
                    None
                }
            }
            Some(KillReason::VoiceTestTimeout) => {
                Some("voice_test 超时无响应被强制回收".to_string())
            }
            Some(KillReason::DictationTimeout) => {
                Some("离线语音推理超时卡死被强制回收".to_string())
            }
            Some(KillReason::ProtocolBreak) => Some(describe_exit_status(
                status,
                proto_err.as_deref().or(Some("IPC 帧格式非法")),
            )),
            None => {
                if proto_err.is_some() {
                    Some(describe_exit_status(status, proto_err.as_deref()))
                } else if status.and_then(|s| s.signal()).is_some() {
                    Some(describe_exit_status(status, None))
                } else if !status.is_some_and(|s| s.success()) {
                    Some(describe_exit_status(status, None))
                } else if had_uncanceled_work {
                    Some("在途推理或预热未完成时子进程提前关闭通道".to_string())
                } else {
                    None
                }
            }
        };

        if let Some(detail) = abnormal_detail {
            let outcome = circuit_mu
                .lock()
                .map(|mut cb| cb.record_abnormal_exit(&self.bundle_fingerprint, &detail))
                .unwrap_or_else(|_| (VOICE_WORKER_CRASH_CODE.to_string(), detail, false));
            if let Ok(mut st) = self.state_mu.lock() {
                st.abnormal_outcome = Some(outcome);
            }
        }
    }

    fn send_command(&self, val: &Value, attach_fd: Option<c_int>) -> Result<(), String> {
        let g = self
            .write_open
            .lock()
            .map_err(|_| "voice-worker 写锁异常".to_string())?;
        if !*g {
            return Err("voice-worker IPC 已断开".to_string());
        }
        send_seqpacket_frame(self.sock_fd, val, attach_fd)
    }

    fn is_child_running(&self) -> bool {
        if let Ok(es) = self.exit_status.lock()
            && es.is_some()
        {
            return false;
        }
        if let Ok(mut cm) = self.child_mu.lock()
            && let Some(ref mut child) = *cm
        {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if let Ok(mut es) = self.exit_status.lock() {
                        *es = Some(status);
                    }
                    let _ = cm.take();
                    return false;
                }
                Ok(None) => return true,
                Err(_) => return false,
            }
        }
        false
    }

    /// B02.1: A connection with ANY unacknowledged `cancelling` request is STRICTLY non-reusable!
    fn is_reusable_for(&self, bundle_fp: &str) -> bool {
        if self.bundle_fingerprint != bundle_fp {
            return false;
        }
        if self.kill_reason.lock().ok().is_some_and(|kr| kr.is_some()) {
            return false;
        }
        if let Ok(st) = self.state_mu.lock() {
            if st.peer_closed || st.reaped_and_accounted || !st.cancelling_reqs.is_empty() {
                return false;
            }
        } else {
            return false;
        }
        self.is_child_running()
    }

    fn is_cancelling(&self) -> bool {
        self.state_mu
            .lock()
            .map(|st| !st.peer_closed && !st.cancelling_reqs.is_empty())
            .unwrap_or(false)
    }

    fn kill_child_now(&self) {
        if let Ok(mut cm) = self.child_mu.lock()
            && let Some(ref mut child) = *cm
        {
            let _ = child.kill();
        }
    }

    fn reap_with_deadline(&self, grace: Duration) -> Option<std::process::ExitStatus> {
        if let Ok(es) = self.exit_status.lock()
            && es.is_some()
        {
            return *es;
        }
        let deadline = Instant::now() + grace;
        loop {
            if let Ok(es) = self.exit_status.lock()
                && es.is_some()
            {
                return *es;
            }
            let mut still_has_child = false;
            if let Ok(mut cm) = self.child_mu.lock()
                && let Some(ref mut child) = *cm
            {
                still_has_child = true;
                if let Ok(Some(status)) = child.try_wait() {
                    if let Ok(mut es) = self.exit_status.lock() {
                        *es = Some(status);
                    }
                    let _ = cm.take();
                    return Some(status);
                }
            }
            if !still_has_child {
                return self.exit_status.lock().ok().and_then(|g| *g);
            }
            if Instant::now() >= deadline {
                let taken = self.child_mu.lock().ok().and_then(|mut cm| cm.take());
                if let Some(mut child) = taken {
                    let _ = child.kill();
                    if let Ok(status) = child.wait() {
                        if let Ok(mut es) = self.exit_status.lock() {
                            *es = Some(status);
                        }
                        return Some(status);
                    }
                }
                return self.exit_status.lock().ok().and_then(|g| *g);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn shutdown_socket_wake(&self) {
        if let Ok(mut w) = self.write_open.lock()
            && *w
        {
            *w = false;
            unsafe {
                let _ = libc::shutdown(self.sock_fd, libc::SHUT_RDWR);
            }
        }
    }

    fn wait_until_accounted(&self, max_wait: Duration) {
        let deadline = Instant::now() + max_wait;
        if let Ok(mut st) = self.state_mu.lock() {
            while !st.reaped_and_accounted {
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let Ok((next_st, _)) = self.state_cv.wait_timeout(st, deadline - now) else {
                    break;
                };
                st = next_st;
            }
        }
    }

    fn force_sigkill_and_reap(&self, reason: KillReason) {
        use std::os::unix::process::ExitStatusExt;

        let is_user_cancel = matches!(
            reason,
            KillReason::UserCancelGraceTimeout | KillReason::UserCancelSupersede
        );
        if !is_user_cancel {
            self.set_kill_reason_if_unset(reason);
        }

        // Hold `child_mu` across `try_wait()` -> `kill()` -> `wait()` -> `exit_status` + `kill_reason`
        // BEFORE shutting down socket or releasing `child_mu`! That prevents `rx_conn` from waking on
        // socket EOF during `child.kill()` and calling `account_exit_once(None)` before `kill_reason`
        // and `exit_status` are atomically published, while still refusing to exempt any worker that
        // had ALREADY died abnormally (`try_wait() -> Ok(Some(!success))`) before user cancel ran.
        if let Ok(mut cm) = self.child_mu.lock()
            && let Some(mut child) = cm.take()
        {
            match child.try_wait() {
                Ok(Some(prior_status)) => {
                    if let Ok(mut es) = self.exit_status.lock() {
                        *es = Some(prior_status);
                    }
                    if is_user_cancel && prior_status.success() {
                        self.set_kill_reason_if_unset(reason);
                    }
                }
                Ok(None) => {
                    let kill_ok = child.kill().is_ok();
                    if let Ok(status) = child.wait() {
                        if let Ok(mut es) = self.exit_status.lock() {
                            *es = Some(status);
                        }
                        if is_user_cancel
                            && kill_ok
                            && (status.success() || status.signal() == Some(libc::SIGKILL))
                        {
                            self.set_kill_reason_if_unset(reason);
                        }
                    }
                }
                Err(_) => {}
            }
        }
        self.shutdown_socket_wake();
        if let Ok(mut st) = self.state_mu.lock() {
            st.peer_closed = true;
            self.state_cv.notify_all();
        }
        self.wait_until_accounted(Duration::from_millis(300));
    }

    fn graceful_shutdown(&self) {
        // B03: Check `try_wait()` via `is_child_running()` FIRST — if the child has ALREADY exited
        // (e.g. crash signal or non-zero exit code), NEVER stamp `CleanShutdown`; let `account_exit_once`
        // account its true `ExitStatus`!
        if self.is_child_running() {
            self.set_kill_reason_if_unset(KillReason::CleanShutdown);
            let _ = self.send_command(&json!({"cmd": "shutdown"}), None);
        }
        self.shutdown_socket_wake();
        let _ = self.reap_with_deadline(Duration::from_millis(300));
        self.wait_until_accounted(Duration::from_millis(300));
    }
}

struct CircuitBreakerState {
    bundle_fingerprint: String,
    crash_times: std::collections::VecDeque<Instant>,
    tripped_fingerprint: Option<String>,
}

impl CircuitBreakerState {
    fn new() -> Self {
        Self {
            bundle_fingerprint: String::new(),
            crash_times: std::collections::VecDeque::new(),
            tripped_fingerprint: None,
        }
    }

    fn sync_bundle(&mut self, fp: &str) {
        if self.bundle_fingerprint != fp {
            self.bundle_fingerprint = fp.to_string();
            self.crash_times.clear();
            if self.tripped_fingerprint.as_deref() != Some(fp) {
                self.tripped_fingerprint = None;
            }
        }
    }

    fn check(&mut self, fp: &str) -> Result<(), (String, String)> {
        self.sync_bundle(fp);
        if self.tripped_fingerprint.as_deref() == Some(fp) {
            return Err((
                VOICE_CIRCUIT_OPEN_CODE.to_string(),
                format!(
                    "[{VOICE_CIRCUIT_OPEN_CODE}] 离线语音子进程在 60 秒内连续异常退出 2 次，当前离线语音资产版本已触发安全熔断；请重新下载或更新离线语音包后再试"
                ),
            ));
        }
        Ok(())
    }

    fn record_success(&mut self, fp: &str) {
        self.sync_bundle(fp);
        self.crash_times.clear();
    }

    fn record_abnormal_exit(&mut self, fp: &str, detail: &str) -> (String, String, bool) {
        self.sync_bundle(fp);
        let now = Instant::now();
        let win = Duration::from_secs(VOICE_CIRCUIT_WINDOW_SECS);
        while let Some(&front) = self.crash_times.front() {
            if now.saturating_duration_since(front) > win {
                self.crash_times.pop_front();
            } else {
                break;
            }
        }
        self.crash_times.push_back(now);
        if self.crash_times.len() >= VOICE_CIRCUIT_MAX_CRASHES {
            self.tripped_fingerprint = Some(fp.to_string());
            (
                VOICE_CIRCUIT_OPEN_CODE.to_string(),
                format!(
                    "[{VOICE_CIRCUIT_OPEN_CODE}] 离线语音子进程在 60 秒内连续异常退出 {} 次（{}），已触发当前资产版本安全熔断",
                    self.crash_times.len(),
                    detail
                ),
                true,
            )
        } else {
            (
                VOICE_WORKER_CRASH_CODE.to_string(),
                format!(
                    "[{VOICE_WORKER_CRASH_CODE}] 本地离线语音子进程异常退出（{}），已自动隔离故障",
                    detail
                ),
                false,
            )
        }
    }
}

fn describe_exit_status(
    status_opt: Option<std::process::ExitStatus>,
    proto_err: Option<&str>,
) -> String {
    use std::os::unix::process::ExitStatusExt;
    if let Some(pe) = proto_err {
        return format!("IPC 协议断裂: {pe}");
    }
    match status_opt {
        Some(st) => {
            if let Some(sig) = st.signal() {
                format!("signal={sig}")
            } else if let Some(code) = st.code() {
                format!("exit_code={code}")
            } else {
                "进程未知终止".to_string()
            }
        }
        None => "IPC 通道意外断开".to_string(),
    }
}

struct PendingSlotGuard<'a> {
    counter: &'a std::sync::atomic::AtomicUsize,
}

impl<'a> Drop for PendingSlotGuard<'a> {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

struct SerialSlotState {
    busy: bool,
    next_owner_token: u64,
    owner_token: u64,
    owner_deadline: Option<Instant>,
    active_worker_gen: Option<u64>,
}

impl SerialSlotState {
    fn new() -> Self {
        Self {
            busy: false,
            next_owner_token: 0,
            owner_token: 0,
            owner_deadline: None,
            active_worker_gen: None,
        }
    }
}

struct SerialOpGuard<'a> {
    lock: &'a (Mutex<SerialSlotState>, std::sync::Condvar),
    owner_token: u64,
}

impl<'a> SerialOpGuard<'a> {
    fn bind_worker_generation(&self, gen_id: u64) {
        if let Ok(mut st) = self.lock.0.lock()
            && st.busy
            && st.owner_token == self.owner_token
        {
            st.active_worker_gen = Some(gen_id);
        }
    }

    fn clear_worker_generation(&self, gen_id: u64) {
        if let Ok(mut st) = self.lock.0.lock()
            && st.busy
            && st.owner_token == self.owner_token
            && st.active_worker_gen == Some(gen_id)
        {
            st.active_worker_gen = None;
        }
    }
}

impl<'a> Drop for SerialOpGuard<'a> {
    fn drop(&mut self) {
        if let Ok(mut st) = self.lock.0.lock() {
            if st.owner_token == self.owner_token {
                st.busy = false;
                st.owner_deadline = None;
                st.active_worker_gen = None;
            }
            self.lock.1.notify_all();
        }
    }
}

struct VoiceWorkerSupervisor {
    serial_lock: (Mutex<SerialSlotState>, std::sync::Condvar),
    queued_or_active_reqs: std::sync::atomic::AtomicUsize,
    active_voice_tests: std::sync::atomic::AtomicUsize,
    conn_mu: Arc<Mutex<Option<Arc<WorkerConnection>>>>,
    circuit_mu: Arc<Mutex<CircuitBreakerState>>,
    cancel_monitor_spawns: AtomicU64,
    next_generation: AtomicU64,
    spawn_count: AtomicU64,
    prewarm_count: AtomicU64,
    idle_timeout_ms: std::sync::atomic::AtomicI32,
    voice_test_timeout_ms: AtomicU64,
    dictation_timeout_ms: AtomicU64,
    #[cfg(test)]
    fault_injection: Mutex<Option<String>>,
}

impl VoiceWorkerSupervisor {
    fn new() -> Self {
        Self {
            serial_lock: (Mutex::new(SerialSlotState::new()), std::sync::Condvar::new()),
            queued_or_active_reqs: std::sync::atomic::AtomicUsize::new(0),
            active_voice_tests: std::sync::atomic::AtomicUsize::new(0),
            conn_mu: Arc::new(Mutex::new(None)),
            circuit_mu: Arc::new(Mutex::new(CircuitBreakerState::new())),
            cancel_monitor_spawns: AtomicU64::new(0),
            next_generation: AtomicU64::new(1),
            spawn_count: AtomicU64::new(0),
            prewarm_count: AtomicU64::new(0),
            idle_timeout_ms: std::sync::atomic::AtomicI32::new(VOICE_WORKER_IDLE_TIMEOUT_MS),
            voice_test_timeout_ms: AtomicU64::new(VOICE_TEST_DEFAULT_TIMEOUT_MS),
            dictation_timeout_ms: AtomicU64::new(VOICE_DICTATION_DEFAULT_TIMEOUT_MS),
            #[cfg(test)]
            fault_injection: Mutex::new(None),
        }
    }

    fn try_acquire_serial_op(&self, owner_deadline: Option<Instant>) -> Option<SerialOpGuard<'_>> {
        let mut slot = self.serial_lock.0.lock().ok()?;
        if slot.busy {
            return None;
        }
        slot.next_owner_token = slot.next_owner_token.wrapping_add(1).max(1);
        let tok = slot.next_owner_token;
        slot.busy = true;
        slot.owner_token = tok;
        slot.owner_deadline = owner_deadline;
        slot.active_worker_gen = None;
        Some(SerialOpGuard {
            lock: &self.serial_lock,
            owner_token: tok,
        })
    }

    /// B01: Bounded deadline-aware wait for the serial worker lock.
    /// If an in-flight dictation/prewarm wedges `OrtRun` past our `hard_deadline`,
    /// atomically match the wedged serial owner's `worker_generation` while still holding
    /// `serial_lock` before detaching from `conn_mu` — NEVER killing a successor generation
    /// that is still within its own `owner_deadline`!
    fn acquire_serial_op_until(
        &self,
        hard_deadline: Instant,
        is_self_test: bool,
        cancel_flag: Option<&AtomicBool>,
        bundle_dir: &Path,
    ) -> Result<SerialOpGuard<'_>, (Option<String>, String, bool)> {
        let wait_started_at = Instant::now();
        let waiter_budget = hard_deadline.saturating_duration_since(wait_started_at);
        let mut slot = self
            .serial_lock
            .0
            .lock()
            .map_err(|_| (None, "离线语音串行调度锁异常".to_string(), false))?;
        let initial_owner: Option<u64> = slot.busy.then_some(slot.owner_token);
        while slot.busy {
            if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
                return Err((
                    None,
                    crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                    false,
                ));
            }
            let now = Instant::now();
            if now >= hard_deadline {
                let owner_past_its_own_deadline =
                    slot.owner_deadline.is_some_and(|dl| now >= dl);
                let current_owner_is_wedged = waiter_budget > Duration::ZERO
                    && (initial_owner == Some(slot.owner_token) || owner_past_its_own_deadline);
                let wedged = if current_owner_is_wedged {
                    if let Some(wedged_gen) = slot.active_worker_gen {
                        let taken = self.conn_mu.lock().ok().and_then(|mut g| {
                            if g.as_ref().is_some_and(|cur| cur.generation == wedged_gen) {
                                g.take()
                            } else {
                                None
                            }
                        });
                        if taken.is_some() {
                            slot.active_worker_gen = None;
                        }
                        taken
                    } else {
                        None
                    }
                } else {
                    None
                };
                let did_preempt = wedged.is_some();
                drop(slot);
                if let Some(conn) = wedged {
                    conn.force_sigkill_and_reap(if is_self_test {
                        KillReason::VoiceTestTimeout
                    } else {
                        KillReason::DictationTimeout
                    });
                }
                let open = self.is_circuit_open(bundle_dir);
                let code = if is_self_test {
                    VOICE_TEST_TIMEOUT_CODE
                } else {
                    VOICE_WORKER_TIMEOUT_CODE
                };
                let msg = if did_preempt {
                    format!(
                        "[{code}] 等待前序离线语音操作超时，已强制终止并回收卡死的 --voice-worker 子进程"
                    )
                } else {
                    format!("[{code}] 等待前序离线语音操作超时")
                };
                return Err((Some(code.to_string()), msg, open));
            }
            let slice = hard_deadline
                .saturating_duration_since(now)
                .min(Duration::from_millis(50));
            let Ok((next_slot, _)) = self.serial_lock.1.wait_timeout(slot, slice) else {
                return Err((None, "离线语音串行条件变量异常".to_string(), false));
            };
            slot = next_slot;
        }
        slot.next_owner_token = slot.next_owner_token.wrapping_add(1).max(1);
        let tok = slot.next_owner_token;
        slot.busy = true;
        slot.owner_token = tok;
        slot.owner_deadline = Some(hard_deadline);
        slot.active_worker_gen = None;
        Ok(SerialOpGuard {
            lock: &self.serial_lock,
            owner_token: tok,
        })
    }

    fn try_acquire_bounded_request_slot(&self) -> Result<PendingSlotGuard<'_>, (Option<String>, String, bool)> {
        // B02.2: Max 1 active request + at most 1 waiting request (e.g. rapid cancel-and-repress superseding old);
        // any unbounded pile-up is rejected fail-fast!
        loop {
            let cur = self.queued_or_active_reqs.load(Ordering::Acquire);
            if cur >= 2 {
                return Err((None, "离线语音工作流请求队列已满，请稍后重试".to_string(), false));
            }
            if self
                .queued_or_active_reqs
                .compare_exchange(cur, cur + 1, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return Ok(PendingSlotGuard {
                    counter: &self.queued_or_active_reqs,
                });
            }
        }
    }

    fn check_circuit_for_bundle(&self, bundle_dir: &Path) -> Result<String, (String, String)> {
        let fp = compute_offline_bundle_fingerprint(bundle_dir);
        let mut cb = self
            .circuit_mu
            .lock()
            .map_err(|_| (VOICE_WORKER_CRASH_CODE.to_string(), "熔断器锁异常".to_string()))?;
        cb.check(&fp)?;
        Ok(fp)
    }

    fn is_circuit_open(&self, bundle_dir: &Path) -> bool {
        self.check_circuit_for_bundle(bundle_dir).is_err()
    }

    fn detach_if_generation(&self, gen_id: u64) {
        if let Ok(mut g) = self.conn_mu.lock()
            && g.as_ref().is_some_and(|cur| cur.generation == gen_id)
        {
            *g = None;
        }
    }

    fn ensure_worker(
        &self,
        bundle_fp: &str,
        serial: Option<&SerialOpGuard<'_>>,
    ) -> Result<Arc<WorkerConnection>, (String, String)> {
        {
            let mut cb = self
                .circuit_mu
                .lock()
                .map_err(|_| (VOICE_WORKER_CRASH_CODE.to_string(), "熔断器锁异常".to_string()))?;
            cb.check(bundle_fp)?;
        }

        let mut stale: Option<(Arc<WorkerConnection>, bool)> = None;
        if let Ok(mut g) = self.conn_mu.lock() {
            if let Some(existing) = g.as_ref() {
                if existing.is_reusable_for(bundle_fp) {
                    let reused = Arc::clone(existing);
                    drop(g);
                    if let Some(s) = serial {
                        s.bind_worker_generation(reused.generation);
                    }
                    return Ok(reused);
                }
                let was_cancelling = existing.is_cancelling();
                if let Some(old) = g.take() {
                    stale = Some((old, was_cancelling));
                }
            }
        }

        // B02.1: If the previous worker generation is STILL `cancelling` (unacknowledged cancel),
        // deterministically SIGKILL + waitpid-reap it BEFORE spawning the new generation!
        if let Some((old, was_cancelling)) = stale {
            if was_cancelling {
                old.force_sigkill_and_reap(KillReason::UserCancelSupersede);
            } else {
                old.graceful_shutdown();
            }
        }

        // Re-check circuit breaker in case the previous worker died abnormally right before replacement!
        {
            let mut cb = self
                .circuit_mu
                .lock()
                .map_err(|_| (VOICE_WORKER_CRASH_CODE.to_string(), "熔断器锁异常".to_string()))?;
            cb.check(bundle_fp)?;
        }

        let gen_id = self.next_generation.fetch_add(1, Ordering::AcqRel);
        let idle_ms = self.idle_timeout_ms.load(Ordering::Acquire);
        #[cfg(test)]
        let init_fault = self.fault_injection.lock().ok().and_then(|g| g.clone());
        #[cfg(not(test))]
        let init_fault: Option<String> = None;

        let conn = WorkerConnection::spawn(
            gen_id,
            bundle_fp.to_string(),
            idle_ms,
            init_fault,
            Arc::clone(&self.circuit_mu),
            Arc::clone(&self.conn_mu),
        )
        .map_err(|e| (VOICE_WORKER_CRASH_CODE.to_string(), e))?;
        self.spawn_count.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut g) = self.conn_mu.lock() {
            *g = Some(Arc::clone(&conn));
        }
        if let Some(s) = serial {
            s.bind_worker_generation(conn.generation);
        }
        Ok(conn)
    }

    fn request_prewarm(&self, request_id: u64, bundle_dir: &Path, cancel_flag: &AtomicBool) {
        if cancel_flag.load(Ordering::Acquire) {
            return;
        }
        let prewarm_dl = Instant::now()
            + Duration::from_millis(self.dictation_timeout_ms.load(Ordering::Acquire));
        let Some(serial) = self.try_acquire_serial_op(Some(prewarm_dl)) else {
            return;
        };
        if cancel_flag.load(Ordering::Acquire) {
            return;
        }
        let Ok(fp) = self.check_circuit_for_bundle(bundle_dir) else {
            return;
        };

        // B02: Retry loop atomically re-verifies `!peer_closed && cancelling_reqs.is_empty()` inside `conn.state_mu`
        // when registering `OP_MASK_PREWARM`; if a cancel intervened between `ensure_worker` and `state_mu.lock()`,
        // force-kill & supersede the old generation immediately!
        let mut attempts = 0usize;
        let conn = loop {
            attempts += 1;
            if attempts > 4 {
                return;
            }
            let Ok(candidate) = self.ensure_worker(&fp, Some(&serial)) else {
                return;
            };
            if cancel_flag.load(Ordering::Acquire) {
                return;
            }
            let (registered, supersede_due_to_cancel) = {
                let Ok(mut st) = candidate.state_mu.lock() else {
                    return;
                };
                if st.user_canceled_reqs.contains(&request_id)
                    || cancel_flag.load(Ordering::Acquire)
                {
                    return;
                }
                if st.peer_closed || st.reaped_and_accounted || !st.cancelling_reqs.is_empty() {
                    (false, !st.cancelling_reqs.is_empty())
                } else {
                    st.add_op(request_id, OP_MASK_PREWARM);
                    (true, false)
                }
            };
            if registered {
                break candidate;
            }
            serial.clear_worker_generation(candidate.generation);
            self.detach_if_generation(candidate.generation);
            if supersede_due_to_cancel {
                candidate.force_sigkill_and_reap(KillReason::UserCancelSupersede);
            } else {
                candidate.graceful_shutdown();
            }
        };

        #[cfg(test)]
        let fault_mode = self.fault_injection.lock().ok().and_then(|g| g.clone());
        #[cfg(not(test))]
        let fault_mode: Option<String> = None;

        if conn
            .send_command(
                &json!({
                    "cmd": "prewarm",
                    "requestId": request_id,
                    "bundleDir": bundle_dir.to_string_lossy(),
                    "faultMode": fault_mode,
                }),
                None,
            )
            .is_ok()
        {
            self.prewarm_count.fetch_add(1, Ordering::AcqRel);
        } else {
            if let Ok(mut st) = conn.state_mu.lock() {
                st.clear_op(request_id, OP_MASK_PREWARM);
            }
            self.detach_if_generation(conn.generation);
            conn.shutdown_socket_wake();
            conn.wait_until_accounted(Duration::from_millis(300));
        }
    }

    fn cancel_request_async(self: &Arc<Self>, request_id: u64) {
        let conn_opt = self.conn_mu.lock().ok().and_then(|g| g.clone());
        let Some(conn) = conn_opt else {
            return;
        };
        let target_gen = conn.generation;
        // B02: Idempotent cancel — ONLY when `cancelling_reqs.insert(request_id)` returns `true`
        // (first transition into cancelling) do we spawn 1 monitor thread; repeated `cancel` calls
        // for an already-canceled request return immediately with 0 extra monitor threads!
        let (first_cancel_send, spawn_single_watcher) = if let Ok(mut st) = conn.state_mu.lock() {
            let newly_marked = st.user_canceled_reqs.insert(request_id);
            let still_in_flight = st.in_flight_ops.contains_key(&request_id) && !st.peer_closed;
            let newly_watching = if still_in_flight {
                st.cancelling_reqs.insert(request_id)
            } else {
                false
            };
            if newly_marked || newly_watching {
                conn.state_cv.notify_all();
            }
            (newly_marked || newly_watching, newly_watching)
        } else {
            (false, false)
        };

        if !first_cancel_send && !spawn_single_watcher {
            return;
        }

        let send_ok = conn
            .send_command(
                &json!({
                    "cmd": "cancel",
                    "requestId": request_id,
                }),
                None,
            )
            .is_ok();
        if !spawn_single_watcher {
            return;
        }
        if !send_ok {
            self.detach_if_generation(target_gen);
            conn.force_sigkill_and_reap(KillReason::UserCancelGraceTimeout);
            return;
        }

        self.cancel_monitor_spawns.fetch_add(1, Ordering::AcqRel);
        let sup = Arc::clone(self);
        std::thread::spawn(move || {
            let grace = Duration::from_millis(VOICE_CANCEL_GRACE_MS);
            let deadline = Instant::now() + grace;
            let mut timed_out = false;
            if let Ok(mut st) = conn.state_mu.lock() {
                loop {
                    // B02.1: Strictly check THIS generation's exact `in_flight_ops` for `request_id`!
                    let drained = st.reaped_and_accounted
                        || st.peer_closed
                        || !st.in_flight_ops.contains_key(&request_id);
                    if drained {
                        st.cancelling_reqs.remove(&request_id);
                        break;
                    }
                    let now = Instant::now();
                    if now >= deadline {
                        timed_out = true;
                        break;
                    }
                    let Ok((next_st, _)) = conn.state_cv.wait_timeout(st, deadline - now) else {
                        return;
                    };
                    st = next_st;
                }
            }
            if timed_out {
                sup.detach_if_generation(target_gen);
                conn.force_sigkill_and_reap(KillReason::UserCancelGraceTimeout);
            }
        });
    }

    fn transcribe_with_deadline(
        &self,
        request_id: u64,
        bundle_dir: &Path,
        samples: &[i16],
        skip_punc: bool,
        is_self_test: bool,
        cancel_flag: Option<&AtomicBool>,
        hard_deadline: Option<Instant>,
        on_telemetry: &mut dyn FnMut(Value),
    ) -> Result<(String, Value), (Option<String>, String, bool)> {
        if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
            return Err((
                None,
                crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                false,
            ));
        }

        let effective_deadline = hard_deadline.unwrap_or_else(|| {
            let ms = if is_self_test {
                self.voice_test_timeout_ms.load(Ordering::Acquire)
            } else {
                self.dictation_timeout_ms.load(Ordering::Acquire)
            };
            Instant::now() + Duration::from_millis(ms)
        });
        let timeout_code = if is_self_test {
            VOICE_TEST_TIMEOUT_CODE
        } else {
            VOICE_WORKER_TIMEOUT_CODE
        };

        let _pending_slot = self.try_acquire_bounded_request_slot()?;
        let serial = self.acquire_serial_op_until(
            effective_deadline,
            is_self_test,
            cancel_flag,
            bundle_dir,
        )?;

        if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
            return Err((
                None,
                crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                false,
            ));
        }
        if Instant::now() >= effective_deadline {
            return Err((
                Some(timeout_code.to_string()),
                format!("[{timeout_code}] 本地离线语音操作在调度前已超时"),
                self.is_circuit_open(bundle_dir),
            ));
        }

        let bundle_fp = self
            .check_circuit_for_bundle(bundle_dir)
            .map_err(|(code, msg)| (Some(code), msg, true))?;

        let (memfd, pcm_bytes) =
            create_pcm16_memfd(samples).map_err(|e| (None, e, false))?;

        #[cfg(test)]
        let fault_mode = self.fault_injection.lock().ok().and_then(|g| g.clone());
        #[cfg(not(test))]
        let fault_mode: Option<String> = None;

        // B02: Atomically re-verify `!st.peer_closed && st.cancelling_reqs.is_empty()` inside `conn.state_mu`
        // when registering `OP_MASK_TRANSCRIBE`; if a concurrent cancel raced into `cancelling_reqs`,
        // immediately force-kill & supersede the old generation and spawn a fresh generation!
        let mut conn_attempts = 0usize;
        let conn = loop {
            conn_attempts += 1;
            if conn_attempts > 4 {
                return Err((
                    Some(VOICE_WORKER_CRASH_CODE.to_string()),
                    "离线语音子进程连接切换超出上限".to_string(),
                    self.is_circuit_open(bundle_dir),
                ));
            }
            let candidate = self
                .ensure_worker(&bundle_fp, Some(&serial))
                .map_err(|(code, msg)| {
                    let open = code == VOICE_CIRCUIT_OPEN_CODE;
                    (Some(code), msg, open)
                })?;
            let (registered, supersede_due_to_cancel) = {
                let mut st = candidate
                    .state_mu
                    .lock()
                    .map_err(|_| (None, "voice-worker 状态锁异常".to_string(), false))?;
                if st.user_canceled_reqs.contains(&request_id)
                    || cancel_flag.is_some_and(|f| f.load(Ordering::Acquire))
                {
                    return Err((
                        None,
                        crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                        false,
                    ));
                }
                if st.peer_closed || st.reaped_and_accounted || !st.cancelling_reqs.is_empty() {
                    (false, !st.cancelling_reqs.is_empty())
                } else {
                    st.add_op(request_id, OP_MASK_TRANSCRIBE);
                    st.telemetry.retain(|(rid, _)| *rid != request_id);
                    st.completed.remove(&request_id);
                    (true, false)
                }
            };
            if registered {
                break candidate;
            }
            serial.clear_worker_generation(candidate.generation);
            self.detach_if_generation(candidate.generation);
            if supersede_due_to_cancel {
                candidate.force_sigkill_and_reap(KillReason::UserCancelSupersede);
            } else {
                candidate.graceful_shutdown();
            }
        };

        use std::os::unix::io::AsRawFd;
        let send_res = conn.send_command(
            &json!({
                "cmd": "transcribe",
                "requestId": request_id,
                "bundleDir": bundle_dir.to_string_lossy(),
                "pcmBytes": pcm_bytes,
                "skipPunc": skip_punc,
                "isSelfTest": is_self_test,
                "faultMode": fault_mode,
            }),
            Some(memfd.as_raw_fd()),
        );
        drop(memfd);

        if let Err(send_err) = send_res {
            self.detach_if_generation(conn.generation);
            conn.shutdown_socket_wake();
            conn.wait_until_accounted(Duration::from_millis(300));
            let recorded = conn
                .state_mu
                .lock()
                .ok()
                .and_then(|st| st.abnormal_outcome.clone());
            if let Some((code, msg, open)) = recorded {
                return Err((Some(code), msg, open));
            }
            let open = self.is_circuit_open(bundle_dir);
            return Err((Some(VOICE_WORKER_CRASH_CODE.to_string()), send_err, open));
        }

        loop {
            let mut pending_snaps: Vec<Value> = Vec::new();
            let mut finished: Option<Result<(String, Value), WorkerExecFailure>> = None;
            let mut peer_done = false;
            let mut recorded_abnormal: Option<(String, String, bool)> = None;
            let mut was_user_canceled = false;
            let mut hit_deadline = false;

            {
                let mut st = conn
                    .state_mu
                    .lock()
                    .map_err(|_| (None, "voice-worker 状态锁异常".to_string(), false))?;
                let mut kept = std::collections::VecDeque::with_capacity(st.telemetry.len());
                while let Some((rid, snap)) = st.telemetry.pop_front() {
                    if rid == request_id {
                        pending_snaps.push(snap);
                    } else {
                        kept.push_back((rid, snap));
                    }
                }
                st.telemetry = kept;

                if pending_snaps.is_empty() {
                    if st.user_canceled_reqs.contains(&request_id)
                        || cancel_flag.is_some_and(|f| f.load(Ordering::Acquire))
                    {
                        was_user_canceled = true;
                    } else if let Some(res) = st.completed.remove(&request_id) {
                        finished = Some(res);
                    } else if st.reaped_and_accounted {
                        peer_done = true;
                        recorded_abnormal = st.abnormal_outcome.clone();
                    } else if Instant::now() >= effective_deadline {
                        hit_deadline = true;
                    } else {
                        let max_wait = effective_deadline
                            .saturating_duration_since(Instant::now())
                            .min(Duration::from_millis(200));
                        let Ok((next_st, _)) = conn.state_cv.wait_timeout(st, max_wait) else {
                            return Err((None, "voice-worker 条件变量异常".to_string(), false));
                        };
                        drop(next_st);
                        continue;
                    }
                }
            }

            for snap in pending_snaps {
                on_telemetry(snap);
            }

            if was_user_canceled {
                return Err((
                    None,
                    crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                    false,
                ));
            }

            if hit_deadline {
                self.detach_if_generation(conn.generation);
                conn.force_sigkill_and_reap(if is_self_test {
                    KillReason::VoiceTestTimeout
                } else {
                    KillReason::DictationTimeout
                });
                let open = self.is_circuit_open(bundle_dir);
                let label = if is_self_test {
                    "本地离线语音自检超时"
                } else {
                    "本地离线语音推理超时"
                };
                return Err((
                    Some(timeout_code.to_string()),
                    format!("[{timeout_code}] {label}，已强制终止并回收 --voice-worker 子进程"),
                    open,
                ));
            }

            if let Some(res) = finished {
                match res {
                    Ok(ok_pair) => {
                        if let Ok(mut cb) = self.circuit_mu.lock() {
                            cb.record_success(&bundle_fp);
                        }
                        return Ok(ok_pair);
                    }
                    Err(WorkerExecFailure::Canceled) => {
                        return Err((
                            None,
                            crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                            false,
                        ));
                    }
                    Err(WorkerExecFailure::Logical(e)) => {
                        return Err((None, e, false));
                    }
                }
            }

            if peer_done {
                if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
                    return Err((
                        None,
                        crate::offline_voice::OFFLINE_CANCELED_ERR.to_string(),
                        false,
                    ));
                }
                if let Some((code, msg, open)) = recorded_abnormal {
                    return Err((Some(code), msg, open));
                }
                let open = self.is_circuit_open(bundle_dir);
                return Err((
                    Some(VOICE_WORKER_CRASH_CODE.to_string()),
                    format!("[{VOICE_WORKER_CRASH_CODE}] 本地离线语音子进程连接关闭"),
                    open,
                ));
            }
        }
    }

    fn active_pid(&self) -> Option<u32> {
        let g = self.conn_mu.lock().ok()?;
        let conn = g.as_ref()?;
        if conn.is_child_running() {
            Some(conn.pid)
        } else {
            None
        }
    }

    #[cfg(test)]
    fn last_spawned_pid_without_reap(&self) -> Option<u32> {
        let g = self.conn_mu.lock().ok()?;
        g.as_ref().map(|c| c.pid)
    }

    fn shutdown(&self) {
        let old = self.conn_mu.lock().ok().and_then(|mut g| g.take());
        if let Some(conn) = old {
            conn.graceful_shutdown();
        }
    }
}

#[derive(Clone, Debug)]
pub enum VoiceWorkerEvent {
    Listening {
        request_id: u64,
        session_id: u64,
        level: f32,
        bands: [f32; 8],
        duration_ms: u64,
    },
    Transcribing {
        request_id: u64,
        session_id: u64,
        duration_ms: u64,
    },
    OfflineTelemetry {
        request_id: u64,
        session_id: u64,
        pipeline: Value,
    },
    Completed {
        request_id: u64,
        session_id: u64,
        text: String,
        latency_ms: u64,
        offline_pipeline: Option<Value>,
    },
    Error {
        request_id: u64,
        session_id: u64,
        error: String,
        error_code: Option<String>,
        circuit_open: bool,
    },
    Idle {
        request_id: u64,
        session_id: u64,
        offline_pipeline: Option<Value>,
    },
    SelfTestTelemetry {
        pipeline: Value,
    },
}

struct ActiveSessionControl {
    request_id: u64,
    session_id: u64,
    released_at: Arc<Mutex<Option<Instant>>>,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
    hold_cv: Arc<(Mutex<bool>, std::sync::Condvar)>,
}

impl ActiveSessionControl {
    fn signal_stop(&self) {
        let now = Instant::now();
        if let Ok(mut rel) = self.released_at.lock()
            && rel.is_none()
        {
            *rel = Some(now);
        }
        self.stop_flag.store(true, Ordering::Release);
        if let Ok(mut g) = self.hold_cv.0.lock() {
            *g = true;
            self.hold_cv.1.notify_all();
        }
    }

    fn signal_cancel(&self) {
        let now = Instant::now();
        if let Ok(mut rel) = self.released_at.lock()
            && rel.is_none()
        {
            *rel = Some(now);
        }
        self.cancel_flag.store(true, Ordering::Release);
        self.stop_flag.store(true, Ordering::Release);
        if let Ok(mut g) = self.hold_cv.0.lock() {
            *g = true;
            self.hold_cv.1.notify_all();
        }
    }
}

#[cfg(test)]
type LiveMicSimFn =
    Box<dyn FnOnce(&AtomicBool, &AtomicBool, &mut dyn FnMut(&[i16])) + Send + 'static>;

pub struct VoiceEngine {
    wake_read_fd: c_int,
    wake_write_fd: Arc<Mutex<c_int>>,
    queue: Arc<Mutex<Vec<VoiceWorkerEvent>>>,
    supervisor: Arc<VoiceWorkerSupervisor>,
    next_session_id: Arc<AtomicU64>,
    next_request_id: Arc<AtomicU64>,
    canceled_requests: Arc<Mutex<std::collections::VecDeque<u64>>>,
    active: Option<ActiveSessionControl>,
    pub phase: &'static str,
    pub current_session_id: u64,
    pub current_request_id: u64,
    last_stage_session_id: u64,
    #[cfg(test)]
    live_mic_sim: Mutex<Option<LiveMicSimFn>>,
}

impl Default for VoiceEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl VoiceEngine {
    pub fn new() -> Self {
        let mut fds = [-1i32; 2];
        unsafe {
            if libc::pipe(fds.as_mut_ptr()) == 0 {
                for &fd in &fds {
                    let flags = libc::fcntl(fd, libc::F_GETFL);
                    if flags >= 0 {
                        let _ = libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
                    }
                    let fdflags = libc::fcntl(fd, libc::F_GETFD);
                    if fdflags >= 0 {
                        let _ = libc::fcntl(fd, libc::F_SETFD, fdflags | libc::FD_CLOEXEC);
                    }
                }
            }
        }
        Self {
            wake_read_fd: fds[0],
            wake_write_fd: Arc::new(Mutex::new(fds[1])),
            queue: Arc::new(Mutex::new(Vec::new())),
            supervisor: Arc::new(VoiceWorkerSupervisor::new()),
            next_session_id: Arc::new(AtomicU64::new(1)),
            next_request_id: Arc::new(AtomicU64::new(1)),
            canceled_requests: Arc::new(Mutex::new(std::collections::VecDeque::with_capacity(64))),
            active: None,
            phase: "idle",
            current_session_id: 0,
            current_request_id: 0,
            last_stage_session_id: 0,
            #[cfg(test)]
            live_mic_sim: Mutex::new(None),
        }
    }

    pub fn wake_fd(&self) -> Option<c_int> {
        if self.wake_read_fd >= 0 {
            Some(self.wake_read_fd)
        } else {
            None
        }
    }

    pub fn has_pending_events(&self) -> bool {
        self.queue
            .lock()
            .map(|q| !q.is_empty())
            .unwrap_or(false)
    }

    fn record_canceled_request(&self, request_id: u64) {
        if request_id == 0 {
            return;
        }
        if let Ok(mut cq) = self.canceled_requests.lock() {
            if !cq.contains(&request_id) {
                if cq.len() >= 128 {
                    cq.pop_front();
                }
                cq.push_back(request_id);
            }
        }
    }

    pub fn is_request_uncanceled(&self, request_id: u64) -> bool {
        if request_id == 0 {
            return false;
        }
        if let Ok(cq) = self.canceled_requests.lock() {
            !cq.contains(&request_id)
        } else {
            false
        }
    }

    pub fn active_worker_pid(&self) -> Option<u32> {
        self.supervisor.active_pid()
    }

    #[cfg(test)]
    pub fn peek_worker_pid_without_reap_for_test(&self) -> Option<u32> {
        self.supervisor.last_spawned_pid_without_reap()
    }

    pub fn worker_spawn_count(&self) -> u64 {
        self.supervisor.spawn_count.load(Ordering::Acquire)
    }

    pub fn prewarm_dispatch_count(&self) -> u64 {
        self.supervisor.prewarm_count.load(Ordering::Acquire)
    }

    pub fn is_circuit_breaker_open(&self, paths: &KBPaths) -> bool {
        if !is_offline_voice_bundle_ready(paths) {
            return false;
        }
        self.supervisor
            .is_circuit_open(&offline_voice_bundle_dir(paths))
    }

    pub fn shutdown_worker(&self) {
        self.supervisor.shutdown();
    }

    #[cfg(test)]
    pub fn set_worker_fault_injection_for_test(&self, mode: Option<String>) {
        if let Ok(mut g) = self.supervisor.fault_injection.lock() {
            *g = mode;
        }
    }

    #[cfg(test)]
    pub fn set_worker_idle_timeout_ms_for_test(&self, ms: i32) {
        self.supervisor
            .idle_timeout_ms
            .store(ms.max(50), Ordering::Release);
    }

    #[cfg(test)]
    pub fn set_voice_test_timeout_ms_for_test(&self, ms: u64) {
        self.supervisor
            .voice_test_timeout_ms
            .store(ms.max(50), Ordering::Release);
    }

    #[cfg(test)]
    pub fn set_dictation_timeout_ms_for_test(&self, ms: u64) {
        self.supervisor
            .dictation_timeout_ms
            .store(ms.max(50), Ordering::Release);
    }

    #[cfg(test)]
    pub fn cancel_monitor_spawn_count_for_test(&self) -> u64 {
        self.supervisor.cancel_monitor_spawns.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub fn set_live_mic_simulator_for_test<F>(&self, sim: F)
    where
        F: FnOnce(&AtomicBool, &AtomicBool, &mut dyn FnMut(&[i16])) + Send + 'static,
    {
        if let Ok(mut g) = self.live_mic_sim.lock() {
            *g = Some(Box::new(sim));
        }
    }

    #[cfg(test)]
    pub fn spawn_idle_worker_for_test(&self, paths: &KBPaths) -> Result<u32, String> {
        let bdir = offline_voice_bundle_dir(paths);
        let fp = self
            .supervisor
            .check_circuit_for_bundle(&bdir)
            .map_err(|(_, msg)| msg)?;
        let conn = self
            .supervisor
            .ensure_worker(&fp, None)
            .map_err(|(_, msg)| msg)?;
        Ok(conn.pid)
    }

    #[cfg(test)]
    pub fn simulate_crash_before_user_cancel_for_test(
        &self,
        paths: &KBPaths,
        crash_sig: c_int,
        use_supersede: bool,
    ) -> Result<(), String> {
        let bdir = offline_voice_bundle_dir(paths);
        let fp = self
            .supervisor
            .check_circuit_for_bundle(&bdir)
            .map_err(|(_, msg)| msg)?;
        let conn = self
            .supervisor
            .ensure_worker(&fp, None)
            .map_err(|(_, msg)| msg)?;
        let pid = conn.pid;
        unsafe {
            libc::kill(pid as i32, crash_sig);
        }
        // Wait (without reaping, via WNOWAIT, or until rx_conn reaps) for child death BEFORE user cancel runs!
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_millis(500) {
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let rc = unsafe {
                libc::waitid(
                    libc::P_PID,
                    pid as libc::id_t,
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                )
            };
            if rc < 0 || unsafe { info.si_pid() } != 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        self.supervisor.detach_if_generation(conn.generation);
        conn.force_sigkill_and_reap(if use_supersede {
            KillReason::UserCancelSupersede
        } else {
            KillReason::UserCancelGraceTimeout
        });
        Ok(())
    }

    #[cfg(test)]
    pub fn verify_generation_bound_serial_timeout_handoff_for_test(&self, paths: &KBPaths) -> Result<(), String> {
        let bdir = offline_voice_bundle_dir(paths);
        let fp = self
            .supervisor
            .check_circuit_for_bundle(&bdir)
            .map_err(|(_, msg)| msg)?;

        // Part A: Generation mismatch guard — Owner 1 holds `serial_lock` bound to G1, while `conn_mu`
        //         already holds successor G2 (`G2 != G1`) when Waiter's deadline fires -> G2 MUST survive!
        {
            let guard = self
                .supervisor
                .try_acquire_serial_op(Some(Instant::now() + Duration::from_secs(5)))
                .ok_or_else(|| "failed to acquire serial_lock in Part A".to_string())?;
            let c1 = self
                .supervisor
                .ensure_worker(&fp, Some(&guard))
                .map_err(|(_, m)| m)?;
            let g1 = c1.generation;
            self.supervisor.detach_if_generation(g1);
            c1.graceful_shutdown();

            // Install successor G2 in `conn_mu`, while `guard` intentionally keeps `active_worker_gen = Some(g1)`!
            let c2 = self
                .supervisor
                .ensure_worker(&fp, None)
                .map_err(|(_, m)| m)?;
            let g2 = c2.generation;
            let pid2 = c2.pid;
            assert_ne!(g1, g2);
            guard.bind_worker_generation(g1);

            let sup_w = Arc::clone(&self.supervisor);
            let bdir_w = bdir.clone();
            let waiter = std::thread::spawn(move || {
                sup_w
                    .acquire_serial_op_until(
                        Instant::now() + Duration::from_millis(75),
                        true,
                        None,
                        &bdir_w,
                    )
                    .err()
            });
            let err_opt = waiter.join().map_err(|_| "waiter panicked in Part A".to_string())?;
            let Some((code_opt, _, _)) = err_opt else {
                return Err("Expected Part A waiter to hit 75ms deadline".to_string());
            };
            if code_opt.as_deref() != Some(VOICE_TEST_TIMEOUT_CODE) {
                return Err(format!("Unexpected Part A code: {code_opt:?}"));
            }
            if !c2.is_child_running() || self.supervisor.active_pid() != Some(pid2) {
                return Err(format!("Part A regression: non-matching successor G2 (pid={pid2}) was killed!"));
            }
            drop(guard);
        }

        // Part B (Astra counterexample): `voice_test_timeout = 150ms` < `dictation_timeout = 1_500ms`.
        //   - At 0ms: Waiter W (`is_self_test = true`, budget 260ms) starts waiting on Owner A (`token_A`, worker `G1`).
        //   - At ~5ms: Owner A finishes cleanly, retires `G1`, and hands off `serial_lock` to long-dictation
        //     Owner B (`token_B != token_A`, `owner_deadline = now + 1_500ms`), which spawns fresh generation `G2 != G1`!
        //   - At ~260ms: Waiter W's deadline expires AFTER Owner B has already held `serial_lock` for ~255ms > 150ms
        //     (`voice_test_timeout_ms`), while Owner B is STILL well within its own 1_500ms `owner_deadline`!
        //   - ASSERT: Waiter W returns `VOICE_TEST_TIMEOUT`, Owner B's `G2` worker is NOT killed, and
        //     circuit-breaker `crash_times` count stays strictly 0!
        {
            self.set_voice_test_timeout_ms_for_test(150);
            self.set_dictation_timeout_ms_for_test(1_500);

            let sup_h = Arc::clone(&self.supervisor);
            let fp_h = fp.clone();
            let (tx_g1_ready, rx_g1_ready) = std::sync::mpsc::channel();
            let (tx_w_entered, rx_w_entered) = std::sync::mpsc::channel();
            let (tx_g2_spawned, rx_g2_spawned) = std::sync::mpsc::channel();
            let (tx_done, rx_done) = std::sync::mpsc::channel();

            let holder = std::thread::spawn(move || {
                let g_owner_a = sup_h
                    .try_acquire_serial_op(Some(Instant::now() + Duration::from_millis(1_500)))
                    .expect("owner A acquire");
                let c1 = sup_h.ensure_worker(&fp_h, Some(&g_owner_a)).expect("owner A worker G1");
                let g1 = c1.generation;
                tx_g1_ready.send(g1).unwrap();

                // Wait until Waiter W is sleeping inside `acquire_serial_op_until`, then hand off at ~5ms
                // to successor Owner B (`owner_deadline = now + 1_500ms`) with brand-new worker `G2 != G1`!
                rx_w_entered.recv().unwrap();
                std::thread::sleep(Duration::from_millis(5));
                sup_h.detach_if_generation(g1);
                c1.graceful_shutdown();

                let mut g_owner_b = g_owner_a;
                let owner_b_deadline = Instant::now() + Duration::from_millis(1_500);
                if let Ok(mut st) = sup_h.serial_lock.0.lock() {
                    st.next_owner_token = st.next_owner_token.wrapping_add(1).max(1);
                    let tok_b = st.next_owner_token;
                    st.owner_token = tok_b;
                    st.owner_deadline = Some(owner_b_deadline);
                    st.active_worker_gen = None;
                    g_owner_b.owner_token = tok_b;
                }
                let c2 = sup_h.ensure_worker(&fp_h, Some(&g_owner_b)).expect("owner B spawn G2");
                assert_ne!(c2.generation, g1, "Owner B must bind a fresh worker generation G2 != G1");
                sup_h.serial_lock.1.notify_all();
                tx_g2_spawned.send((c2.generation, c2.pid)).unwrap();

                rx_done.recv().unwrap();
                let alive = c2.is_child_running();
                let pid = c2.pid;
                drop(g_owner_b);
                (alive, pid)
            });

            let _g1 = rx_g1_ready.recv().map_err(|e| e.to_string())?;
            let sup_w = Arc::clone(&self.supervisor);
            let bdir_w = bdir.clone();
            let waiter = std::thread::spawn(move || {
                sup_w
                    .acquire_serial_op_until(
                        Instant::now() + Duration::from_millis(265),
                        true,
                        None,
                        &bdir_w,
                    )
                    .err()
            });
            // Give Waiter W 10ms to record `initial_owner = Some(token_A)` and block on `wait_timeout`
            std::thread::sleep(Duration::from_millis(10));
            tx_w_entered.send(()).unwrap();

            let (g2, expected_pid2) = rx_g2_spawned.recv().map_err(|e| e.to_string())?;
            // Waiter W now waits another ~250ms (> 150ms = voice_test_timeout_ms!) while Owner B holds G2
            let w_err = waiter.join().map_err(|_| "waiter W panicked".to_string())?;
            let Some((w_code, _, w_open)) = w_err else {
                tx_done.send(()).ok();
                return Err("Expected Waiter W to time out at 265ms while Owner B ran long dictation".to_string());
            };
            if w_code.as_deref() != Some(VOICE_TEST_TIMEOUT_CODE) || w_open {
                tx_done.send(()).ok();
                return Err(format!("Unexpected Waiter W error tuple: code={w_code:?}, open={w_open}"));
            }

            let crash_cnt = self
                .supervisor
                .circuit_mu
                .lock()
                .map(|cb| cb.crash_times.len())
                .unwrap_or(999);
            let active_now = self.supervisor.active_pid();
            tx_done.send(()).unwrap();
            let (g2_alive, pid_after) = holder.join().map_err(|_| "holder panicked".to_string())?;
            if !g2_alive || pid_after != expected_pid2 || active_now != Some(expected_pid2) {
                return Err(format!(
                    "Astra counterexample regression: Owner B long-dictation G2 (gen={g2}, pid={expected_pid2}) was killed after holding > voice_test_timeout!"
                ));
            }
            if crash_cnt != 0 {
                return Err(format!(
                    "Astra counterexample regression: circuit breaker recorded {crash_cnt} abnormal exits (expected 0)!"
                ));
            }
        }

        // Part C: If a handed-off Owner C (`token_C != token_A`) genuinely exceeds its OWN `owner_deadline`,
        //         then a timing-out waiter IS allowed to preempt & reap Owner C's wedged worker!
        {
            let sup_c = Arc::clone(&self.supervisor);
            let fp_c = fp.clone();
            let (tx_ready_c, rx_ready_c) = std::sync::mpsc::channel();
            let (tx_w_in_c, rx_w_in_c) = std::sync::mpsc::channel();
            let (tx_done_c, rx_done_c) = std::sync::mpsc::channel();

            let holder_c = std::thread::spawn(move || {
                let mut g_c = sup_c
                    .try_acquire_serial_op(Some(Instant::now() + Duration::from_secs(2)))
                    .expect("initial acquire Part C");
                let c_old = sup_c.ensure_worker(&fp_c, Some(&g_c)).expect("initial worker Part C");
                tx_ready_c.send(()).unwrap();
                rx_w_in_c.recv().unwrap();

                // Hand off to Owner C whose OWN `owner_deadline` expires in 40ms (< Waiter's 130ms deadline!)
                if let Ok(mut st) = sup_c.serial_lock.0.lock() {
                    st.next_owner_token = st.next_owner_token.wrapping_add(1).max(1);
                    let tok_c = st.next_owner_token;
                    st.owner_token = tok_c;
                    st.owner_deadline = Some(Instant::now() + Duration::from_millis(40));
                    st.active_worker_gen = Some(c_old.generation);
                    g_c.owner_token = tok_c;
                }
                sup_c.serial_lock.1.notify_all();
                rx_done_c.recv().unwrap();
                let still_alive = c_old.is_child_running();
                drop(g_c);
                still_alive
            });

            rx_ready_c.recv().map_err(|e| e.to_string())?;
            let sup_wc = Arc::clone(&self.supervisor);
            let bdir_wc = bdir.clone();
            let waiter_c = std::thread::spawn(move || {
                sup_wc
                    .acquire_serial_op_until(
                        Instant::now() + Duration::from_millis(130),
                        true,
                        None,
                        &bdir_wc,
                    )
                    .err()
            });
            std::thread::sleep(Duration::from_millis(10));
            tx_w_in_c.send(()).unwrap();

            let wc_err = waiter_c.join().map_err(|_| "waiter_c panicked".to_string())?;
            assert!(wc_err.is_some(), "waiter_c must time out");
            tx_done_c.send(()).unwrap();
            let wedged_still_alive = holder_c.join().map_err(|_| "holder_c panicked".to_string())?;
            if wedged_still_alive {
                return Err("Expected handed-off Owner C past its OWN owner_deadline to be reaped!".to_string());
            }
            let strikes = self
                .supervisor
                .circuit_mu
                .lock()
                .map(|cb| cb.crash_times.len())
                .unwrap_or(0);
            if strikes != 1 {
                return Err(format!("Expected 1 timeout strike for wedged Owner C past own deadline, got {strikes}"));
            }
        }

        self.set_voice_test_timeout_ms_for_test(VOICE_TEST_DEFAULT_TIMEOUT_MS);
        self.set_dictation_timeout_ms_for_test(VOICE_DICTATION_DEFAULT_TIMEOUT_MS);
        self.supervisor.shutdown();
        Ok(())
    }

    #[cfg(test)]
    pub fn enqueue_worker_event_for_test(&self, ev: VoiceWorkerEvent) {
        if let Ok(mut q) = self.queue.lock() {
            q.push(ev);
        }
        if let Ok(g) = self.wake_write_fd.lock()
            && *g >= 0
        {
            let b = [1u8; 1];
            unsafe {
                let _ = libc::write(*g, b.as_ptr() as *const c_void, 1);
            }
        }
    }

    pub fn drain_events(&mut self) -> Vec<VoiceWorkerEvent> {
        if self.wake_read_fd >= 0 {
            let mut scratch = [0u8; 64];
            unsafe {
                while libc::read(
                    self.wake_read_fd,
                    scratch.as_mut_ptr() as *mut c_void,
                    scratch.len(),
                ) > 0
                {}
            }
        }
        let events = if let Ok(mut q) = self.queue.lock() {
            std::mem::take(&mut *q)
        } else {
            Vec::new()
        };
        for ev in &events {
            match ev {
                VoiceWorkerEvent::Listening {
                    request_id,
                    session_id,
                    ..
                } => {
                    if *request_id >= self.current_request_id
                        && *session_id >= self.current_session_id
                        && self.is_request_uncanceled(*request_id)
                    {
                        self.phase = "listening";
                    }
                }
                VoiceWorkerEvent::Transcribing {
                    request_id,
                    session_id,
                    ..
                }
                | VoiceWorkerEvent::OfflineTelemetry {
                    request_id,
                    session_id,
                    ..
                } => {
                    if *request_id >= self.current_request_id
                        && *session_id >= self.current_session_id
                        && self.phase != "idle"
                        && self.is_request_uncanceled(*request_id)
                    {
                        self.phase = "transcribing";
                    }
                }
                VoiceWorkerEvent::Completed {
                    request_id,
                    session_id,
                    ..
                }
                | VoiceWorkerEvent::Error {
                    request_id,
                    session_id,
                    ..
                }
                | VoiceWorkerEvent::Idle {
                    request_id,
                    session_id,
                    ..
                } => {
                    if *request_id >= self.current_request_id
                        && *session_id >= self.current_session_id
                    {
                        self.phase = "idle";
                        if self.active.as_ref().map(|a| a.request_id) == Some(*request_id) {
                            self.active = None;
                        }
                    }
                }
                VoiceWorkerEvent::SelfTestTelemetry { .. } => {}
            }
        }
        events
    }

    pub fn is_stage_session(&self, session_id: u64) -> bool {
        session_id != 0 && self.last_stage_session_id == session_id
    }

    pub fn start_session(
        &mut self,
        paths: &KBPaths,
        sensitive: bool,
        input_ctx: VoiceInputContext,
        synthetic_pcm: Option<Vec<i16>>,
    ) -> Value {
        self.start_session_for_source(paths, sensitive, input_ctx, synthetic_pcm, false)
    }

    pub fn start_session_for_source(
        &mut self,
        paths: &KBPaths,
        sensitive: bool,
        input_ctx: VoiceInputContext,
        synthetic_pcm: Option<Vec<i16>>,
        stage_only: bool,
    ) -> Value {
        if sensitive {
            return json!({"ok": false, "error": "Voice dictation disabled in password/sensitive fields"});
        }
        let cfg = ResolvedVoiceConfig::load_runtime(paths, None);
        if !cfg.enabled {
            return json!({"ok": false, "error": "Voice input is disabled"});
        }
        if cfg.mode == "local" {
            if !is_offline_voice_bundle_ready(paths) {
                return json!({"ok": false, "error": "本地离线语音工作流尚未下载安装"});
            }
            let bdir = offline_voice_bundle_dir(paths);
            if let Err((code, msg)) = self.supervisor.check_circuit_for_bundle(&bdir) {
                return json!({
                    "ok": false,
                    "error": msg,
                    "errorCode": code,
                    "circuitBreakerOpen": true,
                });
            }
        }

        if let Some(prev) = self.active.take() {
            self.record_canceled_request(prev.request_id);
            prev.signal_cancel();
            self.supervisor.cancel_request_async(prev.request_id);
        }

        let sid = self.next_session_id.fetch_add(1, Ordering::Relaxed);
        let rid = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        if stage_only {
            self.last_stage_session_id = sid;
        }
        let press_started_at = Instant::now();
        let released_at = Arc::new(Mutex::new(None));
        let stop_flag = Arc::new(AtomicBool::new(false));
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let hold_cv = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let captured_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        self.current_session_id = sid;
        self.current_request_id = rid;
        self.phase = "listening";
        self.active = Some(ActiveSessionControl {
            request_id: rid,
            session_id: sid,
            released_at: Arc::clone(&released_at),
            stop_flag: Arc::clone(&stop_flag),
            cancel_flag: Arc::clone(&cancel_flag),
            hold_cv: Arc::clone(&hold_cv),
        });

        // B09 & Spec 5: Delay Stage 2 ORT prewarm until >= 300ms continuous PTT hold AND >= 300ms (4800 samples) eligible audio!
        // If synthetic_pcm total length is < 4800 samples (< 300ms), skip spawning the prewarm timer altogether -> 0 worker spawns!
        let eligible_for_prewarm = cfg.mode == "local"
            && synthetic_pcm
                .as_ref()
                .map(|s| s.len() >= VOICE_MIN_DURATION_SAMPLES)
                .unwrap_or(true);
        if eligible_for_prewarm {
            let sup_pw = Arc::clone(&self.supervisor);
            let bdir_pw = offline_voice_bundle_dir(paths);
            let stop_pw = Arc::clone(&stop_flag);
            let cancel_pw = Arc::clone(&cancel_flag);
            let cv_pw = Arc::clone(&hold_cv);
            let rel_pw = Arc::clone(&released_at);
            let cap_cnt_pw = Arc::clone(&captured_count);
            std::thread::spawn(move || {
                let deadline = press_started_at + Duration::from_millis(VOICE_PREWARM_DELAY_MS);
                let Ok(mut stopped) = cv_pw.0.lock() else {
                    return;
                };
                while !*stopped
                    && !stop_pw.load(Ordering::Acquire)
                    && !cancel_pw.load(Ordering::Acquire)
                {
                    let now = Instant::now();
                    if now >= deadline
                        && cap_cnt_pw.load(Ordering::Acquire) >= VOICE_MIN_DURATION_SAMPLES
                    {
                        break;
                    }
                    let wait_dur = if now < deadline {
                        deadline - now
                    } else {
                        Duration::from_millis(10)
                    };
                    let Ok((next_g, _)) = cv_pw.1.wait_timeout(stopped, wait_dur) else {
                        return;
                    };
                    stopped = next_g;
                }
                if *stopped
                    || stop_pw.load(Ordering::Acquire)
                    || cancel_pw.load(Ordering::Acquire)
                    || cap_cnt_pw.load(Ordering::Acquire) < VOICE_MIN_DURATION_SAMPLES
                {
                    return;
                }
                drop(stopped);
                if rel_pw.lock().ok().is_some_and(|r| r.is_some()) {
                    return;
                }
                if Instant::now().saturating_duration_since(press_started_at)
                    < Duration::from_millis(VOICE_MIN_DURATION_MS)
                {
                    return;
                }
                if cap_cnt_pw.load(Ordering::Acquire) < VOICE_MIN_DURATION_SAMPLES {
                    return;
                }
                sup_pw.request_prewarm(rid, &bdir_pw, &cancel_pw);
            });
        }

        let queue = Arc::clone(&self.queue);
        let sup_work = Arc::clone(&self.supervisor);
        let paths_clone = paths.clone();
        let wake_w = Arc::clone(&self.wake_write_fd);
        let runtime_dir = paths.ibus_socket_dir();
        let cv_cap = Arc::clone(&hold_cv);
        let rel_work = Arc::clone(&released_at);
        let cap_cnt_work = Arc::clone(&captured_count);
        #[cfg(test)]
        let live_mic_sim_fn = if synthetic_pcm.is_none() {
            self.live_mic_sim.lock().ok().and_then(|mut g| g.take())
        } else {
            None
        };

        let push_ev = move |ev: VoiceWorkerEvent| {
            if let Ok(mut q) = queue.lock() {
                q.push(ev);
            }
            if let Ok(g) = wake_w.lock()
                && *g >= 0
            {
                let b = [1u8; 1];
                unsafe {
                    let _ = libc::write(*g, b.as_ptr() as *const c_void, 1);
                }
            }
        };

        std::thread::spawn(move || {
            let started = Instant::now();
            let max_samples = VOICE_MAX_PCM_SAMPLES;
            let mut captured: Vec<i16> = Vec::with_capacity(VOICE_SAMPLE_RATE as usize * 8);

            push_ev(VoiceWorkerEvent::Listening {
                request_id: rid,
                session_id: sid,
                level: 0.0,
                bands: [0.0; 8],
                duration_ms: 0,
            });

            if let Some(synth) = synthetic_pcm {
                let capped_len = synth.len().min(max_samples);
                for chunk in synth[..capped_len].chunks(VOICE_CHUNK_SAMPLES) {
                    if stop_flag.load(Ordering::Acquire) || cancel_flag.load(Ordering::Acquire) {
                        break;
                    }
                    captured.extend_from_slice(chunk);
                    cap_cnt_work.store(captured.len(), Ordering::Release);
                    let (level, bands) = compute_voice_spectrum(chunk);
                    push_ev(VoiceWorkerEvent::Listening {
                        request_id: rid,
                        session_id: sid,
                        level,
                        bands,
                        duration_ms: started.elapsed().as_millis() as u64,
                    });
                    std::thread::sleep(Duration::from_millis(12));
                }
                while !stop_flag.load(Ordering::Acquire)
                    && !cancel_flag.load(Ordering::Acquire)
                    && started.elapsed() < Duration::from_secs(3)
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
            } else if {
                #[cfg(test)]
                {
                    if let Some(sim_fn) = live_mic_sim_fn {
                        let mut feed = |samples: &[i16]| {
                            if captured.len() >= max_samples {
                                return;
                            }
                            let remain = max_samples - captured.len();
                            let take_n = samples.len().min(remain);
                            captured.extend_from_slice(&samples[..take_n]);
                            cap_cnt_work.store(captured.len(), Ordering::Release);
                            let (level, bands) = compute_voice_spectrum(&samples[..take_n]);
                            push_ev(VoiceWorkerEvent::Listening {
                                request_id: rid,
                                session_id: sid,
                                level,
                                bands,
                                duration_ms: started.elapsed().as_millis() as u64,
                            });
                        };
                        sim_fn(&stop_flag, &cancel_flag, &mut feed);
                        true
                    } else {
                        false
                    }
                }
                #[cfg(not(test))]
                {
                    false
                }
            } {
                // Handled by `#[cfg(test)]` simulated live microphone stream.
            } else if let Some(mut pulse) = PulseRecorder::open() {
                let mut chunk = [0i16; VOICE_CHUNK_SAMPLES];
                while !stop_flag.load(Ordering::Acquire)
                    && !cancel_flag.load(Ordering::Acquire)
                    && captured.len() < max_samples
                {
                    if !pulse.read_chunk(&mut chunk) {
                        break;
                    }
                    let remain = max_samples - captured.len();
                    let take_n = chunk.len().min(remain);
                    captured.extend_from_slice(&chunk[..take_n]);
                    cap_cnt_work.store(captured.len(), Ordering::Release);
                    let (level, bands) = compute_voice_spectrum(&chunk[..take_n]);
                    push_ev(VoiceWorkerEvent::Listening {
                        request_id: rid,
                        session_id: sid,
                        level,
                        bands,
                        duration_ms: started.elapsed().as_millis() as u64,
                    });
                }
                drop(pulse);
            } else {
                let mut child = match Command::new("parecord")
                    .args(["--raw", "--format=s16le", "--rate=16000", "--channels=1"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    Ok(c) => c,
                    Err(e) => {
                        if let Ok(mut g) = cv_cap.0.lock() {
                            *g = true;
                            cv_cap.1.notify_all();
                        }
                        push_ev(VoiceWorkerEvent::Error {
                            request_id: rid,
                            session_id: sid,
                            error: format!("Microphone unavailable: {e}"),
                            error_code: None,
                            circuit_open: false,
                        });
                        return;
                    }
                };
                if let Some(mut out) = child.stdout.take() {
                    let mut raw_buf = [0u8; VOICE_CHUNK_SAMPLES * 2];
                    let mut pcm_chunk = [0i16; VOICE_CHUNK_SAMPLES];
                    while !stop_flag.load(Ordering::Acquire)
                        && !cancel_flag.load(Ordering::Acquire)
                        && captured.len() < max_samples
                    {
                        if out.read_exact(&mut raw_buf).is_err() {
                            break;
                        }
                        for i in 0..VOICE_CHUNK_SAMPLES {
                            pcm_chunk[i] = i16::from_le_bytes([raw_buf[i * 2], raw_buf[i * 2 + 1]]);
                        }
                        let remain = max_samples - captured.len();
                        let take_n = pcm_chunk.len().min(remain);
                        captured.extend_from_slice(&pcm_chunk[..take_n]);
                        cap_cnt_work.store(captured.len(), Ordering::Release);
                        let (level, bands) = compute_voice_spectrum(&pcm_chunk[..take_n]);
                        push_ev(VoiceWorkerEvent::Listening {
                            request_id: rid,
                            session_id: sid,
                            level,
                            bands,
                            duration_ms: started.elapsed().as_millis() as u64,
                        });
                    }
                }
                let _ = child.kill();
                let _ = child.wait();
            }

            if let Ok(mut g) = cv_cap.0.lock() {
                *g = true;
                cv_cap.1.notify_all();
            }

            // B09: Strictly require BOTH monotonic wall-clock hold duration >= 300ms
            // (`released_at - press_started_at >= 300ms`) AND `captured_samples >= 4800`!
            let effective_release = rel_work
                .lock()
                .ok()
                .and_then(|g| *g)
                .unwrap_or_else(Instant::now);
            let wall_press_duration =
                effective_release.saturating_duration_since(press_started_at);
            let audio_ms = ((captured.len() as u64) * 1000) / (VOICE_SAMPLE_RATE as u64);
            if cancel_flag.load(Ordering::Acquire)
                || wall_press_duration < Duration::from_millis(VOICE_MIN_DURATION_MS)
                || captured.len() < VOICE_MIN_DURATION_SAMPLES
                || audio_ms < VOICE_MIN_DURATION_MS
            {
                if cfg.mode == "local" {
                    sup_work.cancel_request_async(rid);
                }
                if !cancel_flag.load(Ordering::Acquire) {
                    push_ev(VoiceWorkerEvent::Idle {
                        request_id: rid,
                        session_id: sid,
                        offline_pipeline: None,
                    });
                }
                return;
            }

            push_ev(VoiceWorkerEvent::Transcribing {
                request_id: rid,
                session_id: sid,
                duration_ms: audio_ms,
            });

            let sample_count = captured.len();
            let dev_wav = if cfg.dev_recording_enabled || cfg.mode != "local" {
                Some(encode_wav_s16le_mono(&captured, VOICE_SAMPLE_RATE))
            } else {
                None
            };

            let t_req = Instant::now();
            let mut final_offline_snap: Option<Value> = None;
            let raw_result: Result<String, (Option<String>, String, bool)> = if cfg.mode == "local" {
                let skip_punc = input_ctx.skips_offline_punc();
                let bdir = offline_voice_bundle_dir(&paths_clone);
                let mut emit_stage = |snap: Value| {
                    if !cancel_flag.load(Ordering::Acquire) {
                        push_ev(VoiceWorkerEvent::OfflineTelemetry {
                            request_id: rid,
                            session_id: sid,
                            pipeline: snap,
                        });
                    }
                };
                let dict_timeout_ms = sup_work.dictation_timeout_ms.load(Ordering::Acquire);
                let dict_deadline = Some(t_req + Duration::from_millis(dict_timeout_ms));
                let res = sup_work.transcribe_with_deadline(
                    rid,
                    &bdir,
                    &captured,
                    skip_punc,
                    false,
                    Some(&cancel_flag),
                    dict_deadline,
                    &mut emit_stage,
                );
                drop(captured);
                match res {
                    Ok((txt, snap)) => {
                        final_offline_snap = Some(snap);
                        Ok(txt)
                    }
                    Err(e) => Err(e),
                }
            } else {
                drop(captured);
                let wav_ref = dev_wav.as_deref().unwrap_or(&[]);
                transcribe_wav_http(&cfg, &runtime_dir, sid, wav_ref)
                    .map_err(|e| (None, e, false))
            };

            if cancel_flag.load(Ordering::Acquire) {
                return;
            }
            if let Err((_, ref e, _)) = raw_result
                && e == crate::offline_voice::OFFLINE_CANCELED_ERR
            {
                return;
            }

            let latency_ms = t_req.elapsed().as_millis() as u64;
            let norm_for_trace = raw_result
                .as_ref()
                .map(|txt| normalize_voice_text_for_context(txt, input_ctx))
                .map_err(|(_, e, _)| e.clone());

            if cfg.dev_recording_enabled
                && let Some(wav_bytes) = dev_wav.as_deref()
            {
                record_dev_voice_utterance(
                    &paths_clone,
                    &cfg,
                    sid,
                    input_ctx,
                    audio_ms,
                    sample_count,
                    wav_bytes,
                    latency_ms,
                    &norm_for_trace,
                );
            }

            match raw_result {
                Ok(raw_txt) => {
                    let text = normalize_voice_text_for_context(&raw_txt, input_ctx);
                    push_ev(VoiceWorkerEvent::Completed {
                        request_id: rid,
                        session_id: sid,
                        text,
                        latency_ms,
                        offline_pipeline: final_offline_snap,
                    });
                }
                Err((error_code, err, circuit_open)) => {
                    push_ev(VoiceWorkerEvent::Error {
                        request_id: rid,
                        session_id: sid,
                        error: err,
                        error_code,
                        circuit_open,
                    });
                }
            }
        });

        json!({
            "ok": true,
            "requestId": rid,
            "sessionId": sid,
            "phase": "listening",
            "inputContext": input_ctx.as_str(),
        })
    }

    pub fn on_reload_state(&self, paths: &KBPaths) {
        reset_legacy_dev_recording_in_state(paths);
        let cfg = ResolvedVoiceConfig::load_runtime(paths, None);
        let ready = is_offline_voice_bundle_ready(paths);
        if cfg.mode != "local" || !ready {
            self.supervisor.shutdown();
        }
    }

    fn execute_offline_self_test_with_supervisor(
        supervisor: &VoiceWorkerSupervisor,
        next_request_id: &AtomicU64,
        paths: &KBPaths,
        on_telemetry: &mut dyn FnMut(Value),
    ) -> Value {
        if !is_offline_voice_bundle_ready(paths) {
            return json!({
                "ok": false,
                "status": 0,
                "latencyMs": 0,
                "message": "本地离线语音工作流尚未下载安装",
                "models": [],
            });
        }
        let bdir = offline_voice_bundle_dir(paths);
        let mut synth = vec![0i16; 6400];
        for (i, slot) in synth.iter_mut().enumerate() {
            let ph = (i as f32) * 0.095;
            *slot = ((ph.sin() * 0.6 + (ph * 2.1).cos() * 0.4) * 3200.0) as i16;
        }
        let rid = next_request_id.fetch_add(1, Ordering::Relaxed);
        let t0 = Instant::now();
        let timeout_ms = supervisor.voice_test_timeout_ms.load(Ordering::Acquire);
        let deadline = Some(t0 + Duration::from_millis(timeout_ms));
        match supervisor.transcribe_with_deadline(
            rid,
            &bdir,
            &synth,
            false,
            true,
            None,
            deadline,
            on_telemetry,
        ) {
            Ok((sample_out, snap)) => {
                let total_ms = snap
                    .get("totalDurationMs")
                    .and_then(Value::as_f64)
                    .unwrap_or_else(|| t0.elapsed().as_millis() as f64)
                    .round() as u64;
                json!({
                    "ok": true,
                    "status": 200,
                    "latencyMs": total_ms,
                    "message": format!("本地离线语音自检通过（推理耗时 {total_ms} ms，内存已释放）：{sample_out}"),
                    "sampleOut": sample_out,
                    "offlinePipeline": snap,
                })
            }
            Err((err_code, err, circuit_open)) => {
                let timed_out = err_code.as_deref() == Some(VOICE_TEST_TIMEOUT_CODE);
                json!({
                    "ok": false,
                    "status": if timed_out { 504 } else { 0 },
                    "timedOut": timed_out,
                    "latencyMs": t0.elapsed().as_millis() as u64,
                    "message": err,
                    "errorCode": err_code,
                    "circuitBreakerOpen": circuit_open,
                    "models": [],
                })
            }
        }
    }

    /// B01: Non-blocking asynchronous `voice_test` dispatcher for the Unix IPC event loop.
    /// Enforces a bounded single in-flight self-test slot, runs offline/online self-test off the main thread
    /// under a 12s hard timeout (< Python's 15s IPC timeout), streams live 5-stage telemetry via `wake_fd`,
    /// and writes + flushes the JSON line directly onto `client_stream` on the background thread (0ms main-loop write!).
    pub fn dispatch_voice_test_async(
        &self,
        paths: KBPaths,
        cfg: ResolvedVoiceConfig,
        mut client_stream: std::os::unix::net::UnixStream,
    ) {
        let sup = Arc::clone(&self.supervisor);
        if sup
            .active_voice_tests
            .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            // B02: Bounded single `voice_test` slot — reject concurrent duplicate self-tests
            // with non-blocking socket write (0ms main-loop stall, 0 extra background threads!).
            let _ = client_stream.set_nonblocking(true);
            let busy_resp = json!({
                "ok": false,
                "status": 429,
                "busy": true,
                "latencyMs": 0,
                "message": "已有离线语音自检正在运行，请等待当前自检完成后再试",
                "models": [],
            });
            if let Ok(mut bytes) = serde_json::to_vec(&busy_resp) {
                bytes.push(b'\n');
                let _ = client_stream.write_all(&bytes);
            }
            return;
        }

        let next_rid = Arc::clone(&self.next_request_id);
        let queue = Arc::clone(&self.queue);
        let wake_w = Arc::clone(&self.wake_write_fd);

        let push_ev = move |ev: VoiceWorkerEvent| {
            if let Ok(mut q) = queue.lock() {
                q.push(ev);
            }
            if let Ok(g) = wake_w.lock()
                && *g >= 0
            {
                let b = [1u8; 1];
                unsafe {
                    let _ = libc::write(*g, b.as_ptr() as *const c_void, 1);
                }
            }
        };

        std::thread::spawn(move || {
            let _vt_slot = PendingSlotGuard {
                counter: &sup.active_voice_tests,
            };
            let _ = client_stream.set_nonblocking(false);
            let _ = client_stream.set_write_timeout(Some(Duration::from_millis(2_000)));
            let resp = if cfg.mode == "local" {
                let push_telem = push_ev.clone();
                Self::execute_offline_self_test_with_supervisor(
                    &sup,
                    &next_rid,
                    &paths,
                    &mut |snap| {
                        push_telem(VoiceWorkerEvent::SelfTestTelemetry { pipeline: snap });
                    },
                )
            } else {
                test_voice_endpoint_http(&cfg)
            };
            if let Ok(mut bytes) = serde_json::to_vec(&resp) {
                bytes.push(b'\n');
                let _ = client_stream.write_all(&bytes);
                let _ = client_stream.flush();
            }
        });
    }

    pub fn test_offline_workflow(&self, paths: &KBPaths) -> Value {
        self.test_offline_workflow_with_telemetry(paths, &mut |_| {})
    }

    pub fn test_offline_workflow_with_telemetry(
        &self,
        paths: &KBPaths,
        on_telemetry: &mut dyn FnMut(Value),
    ) -> Value {
        Self::execute_offline_self_test_with_supervisor(
            &self.supervisor,
            &self.next_request_id,
            paths,
            on_telemetry,
        )
    }

    pub fn stop_session(&mut self) -> Value {
        if let Some(act) = self.active.as_ref() {
            act.signal_stop();
            return json!({
                "ok": true,
                "requestId": act.request_id,
                "sessionId": act.session_id,
                "stopping": true,
            });
        }
        json!({"ok": true, "requestId": 0, "sessionId": 0, "stopping": false})
    }

    pub fn cancel_session(&mut self) -> Value {
        let target_rid = self
            .active
            .as_ref()
            .map(|a| a.request_id)
            .unwrap_or(self.current_request_id);
        if target_rid != 0 {
            self.record_canceled_request(target_rid);
            // B07.1: Purge any already-queued events for `target_rid` so a same-turn Completed can NEVER commit!
            if let Ok(mut q) = self.queue.lock() {
                q.retain(|ev| match ev {
                    VoiceWorkerEvent::Listening { request_id, .. }
                    | VoiceWorkerEvent::Transcribing { request_id, .. }
                    | VoiceWorkerEvent::OfflineTelemetry { request_id, .. }
                    | VoiceWorkerEvent::Completed { request_id, .. }
                    | VoiceWorkerEvent::Idle { request_id, .. } => *request_id != target_rid,
                    VoiceWorkerEvent::Error { .. }
                    | VoiceWorkerEvent::SelfTestTelemetry { .. } => true,
                });
            }
        }
        if let Some(act) = self.active.take() {
            act.signal_cancel();
            self.supervisor.cancel_request_async(act.request_id);
            self.phase = "idle";
            return json!({
                "ok": true,
                "requestId": act.request_id,
                "sessionId": act.session_id,
                "canceled": true,
            });
        }
        if target_rid != 0 {
            self.supervisor.cancel_request_async(target_rid);
            self.phase = "idle";
        }
        json!({"ok": true, "requestId": target_rid, "sessionId": self.current_session_id, "canceled": target_rid != 0})
    }
}

impl Drop for VoiceEngine {
    fn drop(&mut self) {
        if let Some(act) = self.active.take() {
            self.record_canceled_request(act.request_id);
            act.signal_cancel();
            self.supervisor.cancel_request_async(act.request_id);
        }
        self.supervisor.shutdown();
        unsafe {
            if let Ok(mut g) = self.wake_write_fd.lock()
                && *g >= 0
            {
                libc::close(*g);
                *g = -1;
            }
            if self.wake_read_fd >= 0 {
                libc::close(self.wake_read_fd);
                self.wake_read_fd = -1;
            }
        }
    }
}
