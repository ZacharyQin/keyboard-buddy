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
pub const VOICE_MIN_DURATION_MS: u64 = 160;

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

#[allow(dead_code)]
type OfflineCreateFn = unsafe extern "C" fn(*const u8, usize, usize) -> *mut c_void;
type OfflineDestroyFn = unsafe extern "C" fn(*mut c_void);
type OfflineTranscribeFn = unsafe extern "C" fn(*const c_void, *const i16, usize, *mut u8, usize) -> isize;
type OfflineTranscribeExFn =
    unsafe extern "C" fn(*const c_void, *const i16, usize, u32, *mut u8, usize) -> isize;
type OfflineSelfTestFn = unsafe extern "C" fn(*const c_void, *mut u8, usize) -> isize;

#[allow(dead_code)]
struct OfflineVoiceRuntime {
    bundle_dir: PathBuf,
    so_stamp: (i64, i64),
    lib_handle: *mut c_void,
    engine_handle: *mut c_void,
    destroy_fn: OfflineDestroyFn,
    transcribe_fn: OfflineTranscribeFn,
    transcribe_ex_fn: Option<OfflineTranscribeExFn>,
    self_test_fn: OfflineSelfTestFn,
}

unsafe impl Send for OfflineVoiceRuntime {}

impl Drop for OfflineVoiceRuntime {
    fn drop(&mut self) {
        unsafe {
            if !self.engine_handle.is_null() {
                (self.destroy_fn)(self.engine_handle);
                self.engine_handle = std::ptr::null_mut();
            }
            if !self.lib_handle.is_null() {
                libc::dlclose(self.lib_handle);
                self.lib_handle = std::ptr::null_mut();
            }
        }
    }
}

#[allow(dead_code)]
impl OfflineVoiceRuntime {
    fn load(bundle_dir: &Path) -> Result<Self, String> {
        let so_path = bundle_dir.join("libkb_voice_offline.so");
        let meta = fs::metadata(&so_path)
            .map_err(|e| format!("无法读取离线语音引擎 {}: {e}", so_path.display()))?;
        let so_stamp = (meta.mtime(), meta.mtime_nsec());
        let c_so = CString::new(so_path.to_string_lossy().as_bytes())
            .map_err(|_| "离线语音库路径含非法字符".to_string())?;

        unsafe {
            let lib = libc::dlopen(c_so.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if lib.is_null() {
                let err_ptr = libc::dlerror();
                let detail = if err_ptr.is_null() {
                    "dlopen returned null".to_string()
                } else {
                    std::ffi::CStr::from_ptr(err_ptr).to_string_lossy().into_owned()
                };
                return Err(format!("加载离线语音引擎失败: {detail}"));
            }

            let load_sym = |sym_name: &str| -> Result<*mut c_void, String> {
                let cs = CString::new(sym_name).unwrap();
                let p = libc::dlsym(lib, cs.as_ptr());
                if p.is_null() {
                    Err(format!("离线语音引擎缺少符号 {sym_name}"))
                } else {
                    Ok(p)
                }
            };

            let create_p = match load_sym("kb_offline_voice_create") {
                Ok(p) => p,
                Err(e) => {
                    libc::dlclose(lib);
                    return Err(e);
                }
            };
            let destroy_p = match load_sym("kb_offline_voice_destroy") {
                Ok(p) => p,
                Err(e) => {
                    libc::dlclose(lib);
                    return Err(e);
                }
            };
            let transcribe_p = match load_sym("kb_offline_voice_transcribe_pcm16") {
                Ok(p) => p,
                Err(e) => {
                    libc::dlclose(lib);
                    return Err(e);
                }
            };
            let self_test_p = match load_sym("kb_offline_voice_self_test") {
                Ok(p) => p,
                Err(e) => {
                    libc::dlclose(lib);
                    return Err(e);
                }
            };

            let ex_cname = CString::new("kb_offline_voice_transcribe_pcm16_ex").unwrap();
            let ex_p = libc::dlsym(lib, ex_cname.as_ptr());
            let transcribe_ex_fn: Option<OfflineTranscribeExFn> = if ex_p.is_null() {
                None
            } else {
                Some(std::mem::transmute(ex_p))
            };

            let create_fn: OfflineCreateFn = std::mem::transmute(create_p);
            let destroy_fn: OfflineDestroyFn = std::mem::transmute(destroy_p);
            let transcribe_fn: OfflineTranscribeFn = std::mem::transmute(transcribe_p);
            let self_test_fn: OfflineSelfTestFn = std::mem::transmute(self_test_p);

            let dir_str = bundle_dir.to_string_lossy();
            let eng = create_fn(dir_str.as_bytes().as_ptr(), dir_str.len(), 2);
            if eng.is_null() {
                libc::dlclose(lib);
                return Err("初始化本地离线五级语音流水线失败，请检查离线资产包完整性".to_string());
            }

            Ok(Self {
                bundle_dir: bundle_dir.to_path_buf(),
                so_stamp,
                lib_handle: lib,
                engine_handle: eng,
                destroy_fn,
                transcribe_fn,
                transcribe_ex_fn,
                self_test_fn,
            })
        }
    }

    fn matches(&self, bundle_dir: &Path) -> bool {
        if self.bundle_dir != bundle_dir {
            return false;
        }
        let Ok(meta) = fs::metadata(bundle_dir.join("libkb_voice_offline.so")) else {
            return false;
        };
        (meta.mtime(), meta.mtime_nsec()) == self.so_stamp
    }

    fn invoke_transcribe_raw(&self, samples: &[i16], flags: u32, out_ptr: *mut u8, out_cap: usize) -> isize {
        unsafe {
            if let Some(ex_fn) = self.transcribe_ex_fn {
                ex_fn(
                    self.engine_handle,
                    samples.as_ptr(),
                    samples.len(),
                    flags,
                    out_ptr,
                    out_cap,
                )
            } else {
                (self.transcribe_fn)(
                    self.engine_handle,
                    samples.as_ptr(),
                    samples.len(),
                    out_ptr,
                    out_cap,
                )
            }
        }
    }

    fn transcribe_pcm16(&self, samples: &[i16], skip_punc: bool) -> Result<String, String> {
        let flags = if skip_punc { KB_VOICE_FLAG_SKIP_PUNC } else { 0 };
        let mut buf = vec![0u8; 32768];
        let n = self.invoke_transcribe_raw(samples, flags, buf.as_mut_ptr(), buf.len());
        if n == -2 {
            let needed = self.invoke_transcribe_raw(samples, flags, std::ptr::null_mut(), 0);
            if needed <= 0 {
                return Ok(String::new());
            }
            let mut big = vec![0u8; (needed as usize) + 16];
            let n2 = self.invoke_transcribe_raw(samples, flags, big.as_mut_ptr(), big.len());
            if n2 < 0 {
                return Err("本地离线语音识别执行失败".to_string());
            }
            return Ok(String::from_utf8_lossy(&big[..n2 as usize]).trim().to_string());
        }
        if n < 0 {
            return Err("本地离线语音识别执行失败".to_string());
        }
        Ok(String::from_utf8_lossy(&buf[..n as usize]).trim().to_string())
    }

    fn run_self_test(&self) -> Result<Value, String> {
        let mut buf = vec![0u8; 16384];
        let n = unsafe { (self.self_test_fn)(self.engine_handle, buf.as_mut_ptr(), buf.len()) };
        if n <= 0 {
            return Err("本地离线语音自检未返回有效结果".to_string());
        }
        let s = String::from_utf8_lossy(&buf[..n as usize]);
        serde_json::from_str::<Value>(&s).map_err(|e| format!("解析离线自检响应失败: {e}"))
    }
}

#[allow(dead_code)]
fn with_offline_runtime<T, F>(
    slot: &Mutex<Option<OfflineVoiceRuntime>>,
    paths: &KBPaths,
    f: F,
) -> Result<T, String>
where
    F: FnOnce(&OfflineVoiceRuntime) -> Result<T, String>,
{
    if !is_offline_voice_bundle_ready(paths) {
        if let Ok(mut guard) = slot.lock() {
            *guard = None;
        }
        return Err("本地离线语音工作流尚未下载安装".to_string());
    }
    let bundle_dir = offline_voice_bundle_dir(paths);
    let mut guard = slot.lock().map_err(|_| "离线语音引擎锁异常".to_string())?;
    let need_reload = guard.as_ref().map(|rt| !rt.matches(&bundle_dir)).unwrap_or(true);
    if need_reload {
        *guard = None;
        let loaded = OfflineVoiceRuntime::load(&bundle_dir)?;
        *guard = Some(loaded);
    }
    let rt = guard.as_ref().ok_or_else(|| "离线语音引擎未就绪".to_string())?;
    f(rt)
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

#[derive(Clone, Debug)]
pub enum VoiceWorkerEvent {
    Listening {
        session_id: u64,
        level: f32,
        bands: [f32; 8],
        duration_ms: u64,
    },
    Transcribing {
        session_id: u64,
        duration_ms: u64,
    },
    OfflineTelemetry {
        session_id: u64,
        pipeline: Value,
    },
    Completed {
        session_id: u64,
        text: String,
        latency_ms: u64,
        offline_pipeline: Option<Value>,
    },
    Error {
        session_id: u64,
        error: String,
    },
    Idle {
        session_id: u64,
        offline_pipeline: Option<Value>,
    },
}

struct ActiveSessionControl {
    session_id: u64,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
}

pub struct VoiceEngine {
    wake_read_fd: c_int,
    wake_write_fd: c_int,
    queue: Arc<Mutex<Vec<VoiceWorkerEvent>>>,
    offline_rt: Arc<Mutex<Option<OfflineVoiceRuntime>>>,
    para_prewarm: crate::offline_voice::ParaPrewarmSlot,
    next_session_id: AtomicU64,
    active: Option<ActiveSessionControl>,
    pub phase: &'static str,
    pub current_session_id: u64,
    last_stage_session_id: u64,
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
            wake_write_fd: fds[1],
            queue: Arc::new(Mutex::new(Vec::new())),
            offline_rt: Arc::new(Mutex::new(None)),
            para_prewarm: Arc::new(Mutex::new(None)),
            next_session_id: AtomicU64::new(1),
            active: None,
            phase: "idle",
            current_session_id: 0,
            last_stage_session_id: 0,
        }
    }

    pub fn wake_fd(&self) -> Option<c_int> {
        if self.wake_read_fd >= 0 {
            Some(self.wake_read_fd)
        } else {
            None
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
                VoiceWorkerEvent::Listening { session_id, .. } => {
                    if *session_id >= self.current_session_id {
                        self.phase = "listening";
                    }
                }
                VoiceWorkerEvent::Transcribing { session_id, .. }
                | VoiceWorkerEvent::OfflineTelemetry { session_id, .. } => {
                    if *session_id >= self.current_session_id && self.phase != "idle" {
                        self.phase = "transcribing";
                    }
                }
                VoiceWorkerEvent::Completed { session_id, .. }
                | VoiceWorkerEvent::Error { session_id, .. }
                | VoiceWorkerEvent::Idle { session_id, .. } => {
                    if *session_id >= self.current_session_id {
                        self.phase = "idle";
                        if self.active.as_ref().map(|a| a.session_id) == Some(*session_id) {
                            self.active = None;
                        }
                    }
                }
            }
        }
        events
    }

    pub fn para_prewarm_handle(&self) -> crate::offline_voice::ParaPrewarmSlot {
        Arc::clone(&self.para_prewarm)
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
        let cfg = ResolvedVoiceConfig::load(paths, None);
        if !cfg.enabled {
            return json!({"ok": false, "error": "Voice input is disabled"});
        }
        if cfg.mode == "local" && !is_offline_voice_bundle_ready(paths) {
            return json!({"ok": false, "error": "本地离线语音工作流尚未下载安装"});
        }

        // Cancel any older active capture first
        if let Some(prev) = self.active.take() {
            prev.cancel_flag.store(true, Ordering::Relaxed);
            prev.stop_flag.store(true, Ordering::Relaxed);
        }

        let sid = self.next_session_id.fetch_add(1, Ordering::Relaxed);
        if stage_only {
            self.last_stage_session_id = sid;
        }
        let stop_flag = Arc::new(AtomicBool::new(false));
        let cancel_flag = Arc::new(AtomicBool::new(false));
        self.current_session_id = sid;
        self.phase = "listening";
        self.active = Some(ActiveSessionControl {
            session_id: sid,
            stop_flag: Arc::clone(&stop_flag),
            cancel_flag: Arc::clone(&cancel_flag),
        });

        let queue = Arc::clone(&self.queue);
        let _offline_slot = Arc::clone(&self.offline_rt);
        let para_prewarm = Arc::clone(&self.para_prewarm);
        if cfg.mode == "local" {
            crate::offline_voice::spawn_para_prewarm(
                Arc::clone(&para_prewarm),
                offline_voice_bundle_dir(paths),
                Arc::clone(&cancel_flag),
            );
        }
        let paths_clone = paths.clone();
        let wake_w = self.wake_write_fd;
        let runtime_dir = paths.ibus_socket_dir();

        let push_ev = move |ev: VoiceWorkerEvent| {
            if let Ok(mut q) = queue.lock() {
                q.push(ev);
            }
            if wake_w >= 0 {
                let b = [1u8; 1];
                unsafe {
                    let _ = libc::write(wake_w, b.as_ptr() as *const c_void, 1);
                }
            }
        };

        std::thread::spawn(move || {
            let started = Instant::now();
            let max_samples = VOICE_SAMPLE_RATE as usize * VOICE_MAX_SECONDS;
            let mut captured: Vec<i16> = Vec::with_capacity(VOICE_SAMPLE_RATE as usize * 8);

            push_ev(VoiceWorkerEvent::Listening {
                session_id: sid,
                level: 0.0,
                bands: [0.0; 8],
                duration_ms: 0,
            });

            if let Some(synth) = synthetic_pcm {
                for chunk in synth.chunks(VOICE_CHUNK_SAMPLES) {
                    if stop_flag.load(Ordering::Relaxed) || cancel_flag.load(Ordering::Relaxed) {
                        break;
                    }
                    captured.extend_from_slice(chunk);
                    let (level, bands) = compute_voice_spectrum(chunk);
                    push_ev(VoiceWorkerEvent::Listening {
                        session_id: sid,
                        level,
                        bands,
                        duration_ms: started.elapsed().as_millis() as u64,
                    });
                    std::thread::sleep(Duration::from_millis(12));
                }
                while !stop_flag.load(Ordering::Relaxed)
                    && !cancel_flag.load(Ordering::Relaxed)
                    && started.elapsed() < Duration::from_secs(3)
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
            } else if let Some(mut pulse) = PulseRecorder::open() {
                let mut chunk = [0i16; VOICE_CHUNK_SAMPLES];
                while !stop_flag.load(Ordering::Relaxed)
                    && !cancel_flag.load(Ordering::Relaxed)
                    && captured.len() < max_samples
                {
                    if !pulse.read_chunk(&mut chunk) {
                        break;
                    }
                    captured.extend_from_slice(&chunk);
                    let (level, bands) = compute_voice_spectrum(&chunk);
                    push_ev(VoiceWorkerEvent::Listening {
                        session_id: sid,
                        level,
                        bands,
                        duration_ms: started.elapsed().as_millis() as u64,
                    });
                }
                drop(pulse); // Immediately close microphone handle when user releases PTT!
            } else {
                // Fallback to parecord raw stdout pipe if libpulse-simple.so.0 is unavailable
                let mut child = match Command::new("parecord")
                    .args(["--raw", "--format=s16le", "--rate=16000", "--channels=1"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    Ok(c) => c,
                    Err(e) => {
                        push_ev(VoiceWorkerEvent::Error {
                            session_id: sid,
                            error: format!("Microphone unavailable: {e}"),
                        });
                        return;
                    }
                };
                if let Some(mut out) = child.stdout.take() {
                    let mut raw_buf = [0u8; VOICE_CHUNK_SAMPLES * 2];
                    let mut pcm_chunk = [0i16; VOICE_CHUNK_SAMPLES];
                    while !stop_flag.load(Ordering::Relaxed)
                        && !cancel_flag.load(Ordering::Relaxed)
                        && captured.len() < max_samples
                    {
                        if out.read_exact(&mut raw_buf).is_err() {
                            break;
                        }
                        for i in 0..VOICE_CHUNK_SAMPLES {
                            pcm_chunk[i] = i16::from_le_bytes([raw_buf[i * 2], raw_buf[i * 2 + 1]]);
                        }
                        captured.extend_from_slice(&pcm_chunk);
                        let (level, bands) = compute_voice_spectrum(&pcm_chunk);
                        push_ev(VoiceWorkerEvent::Listening {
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

            let audio_ms = ((captured.len() as u64) * 1000) / (VOICE_SAMPLE_RATE as u64);
            if cancel_flag.load(Ordering::Relaxed) || audio_ms < VOICE_MIN_DURATION_MS {
                crate::offline_voice::clear_prewarm_slot(&para_prewarm);
                push_ev(VoiceWorkerEvent::Idle {
                    session_id: sid,
                    offline_pipeline: None,
                });
                return;
            }

            push_ev(VoiceWorkerEvent::Transcribing {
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
            let raw_result = if cfg.mode == "local" {
                unsafe {
                    let _ = libc::setpriority(libc::PRIO_PROCESS, 0, 5);
                }
                let skip_punc = input_ctx.skips_offline_punc();
                let bdir = offline_voice_bundle_dir(&paths_clone);
                let mut emit_stage = |snap: Value| {
                    push_ev(VoiceWorkerEvent::OfflineTelemetry {
                        session_id: sid,
                        pipeline: snap,
                    });
                };
                let res = crate::offline_voice::execute_offline_5stage_pipeline(
                    &bdir,
                    &para_prewarm,
                    &captured,
                    skip_punc,
                    false,
                    &mut emit_stage,
                );
                drop(captured);
                match res {
                    Ok((txt, snap)) => {
                        final_offline_snap = Some(snap);
                        Ok(txt)
                    }
                    Err(e) => {
                        crate::offline_voice::clear_prewarm_slot(&para_prewarm);
                        Err(e)
                    }
                }
            } else {
                drop(captured);
                let wav_ref = dev_wav.as_deref().unwrap_or(&[]);
                transcribe_wav_http(&cfg, &runtime_dir, sid, wav_ref)
            };
            let result = raw_result.map(|txt| normalize_voice_text_for_context(&txt, input_ctx));
            let latency_ms = t_req.elapsed().as_millis() as u64;

            if let Some(wav_bytes) = dev_wav.as_deref() {
                record_dev_voice_utterance(
                    &paths_clone,
                    &cfg,
                    sid,
                    input_ctx,
                    audio_ms,
                    sample_count,
                    wav_bytes,
                    latency_ms,
                    &result,
                );
            }

            match result {
                Ok(text) => {
                    push_ev(VoiceWorkerEvent::Completed {
                        session_id: sid,
                        text,
                        latency_ms,
                        offline_pipeline: final_offline_snap,
                    });
                }
                Err(err) => {
                    push_ev(VoiceWorkerEvent::Error {
                        session_id: sid,
                        error: err,
                    });
                }
            }
        });

        json!({
            "ok": true,
            "sessionId": sid,
            "phase": "listening",
            "inputContext": input_ctx.as_str(),
        })
    }

    pub fn on_reload_state(&self, paths: &KBPaths) {
        let cfg = ResolvedVoiceConfig::load(paths, None);
        let ready = is_offline_voice_bundle_ready(paths);
        if cfg.mode != "local" || !ready {
            crate::offline_voice::clear_prewarm_slot(&self.para_prewarm);
        }
        if let Ok(mut guard) = self.offline_rt.try_lock() {
            *guard = None;
        }
    }

    pub fn test_offline_workflow(&self, paths: &KBPaths) -> Value {
        self.test_offline_workflow_with_telemetry(paths, &mut |_| {})
    }

    pub fn test_offline_workflow_with_telemetry(
        &self,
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
        let t0 = Instant::now();
        match crate::offline_voice::execute_offline_5stage_pipeline(
            &bdir,
            &self.para_prewarm,
            &synth,
            false,
            true,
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
            Err(err) => json!({
                "ok": false,
                "status": 0,
                "latencyMs": t0.elapsed().as_millis() as u64,
                "message": err,
                "models": [],
            }),
        }
    }

    pub fn stop_session(&mut self) -> Value {
        if let Some(act) = self.active.as_ref() {
            act.stop_flag.store(true, Ordering::Relaxed);
            return json!({"ok": true, "sessionId": act.session_id, "stopping": true});
        }
        json!({"ok": true, "sessionId": 0, "stopping": false})
    }

    pub fn cancel_session(&mut self) -> Value {
        crate::offline_voice::clear_prewarm_slot(&self.para_prewarm);
        if let Some(act) = self.active.take() {
            act.cancel_flag.store(true, Ordering::Relaxed);
            act.stop_flag.store(true, Ordering::Relaxed);
            self.phase = "idle";
            return json!({"ok": true, "sessionId": act.session_id, "canceled": true});
        }
        json!({"ok": true, "sessionId": 0, "canceled": false})
    }
}

impl Drop for VoiceEngine {
    fn drop(&mut self) {
        if let Some(act) = self.active.take() {
            act.cancel_flag.store(true, Ordering::Relaxed);
            act.stop_flag.store(true, Ordering::Relaxed);
        }
        unsafe {
            if self.wake_read_fd >= 0 {
                libc::close(self.wake_read_fd);
            }
            if self.wake_write_fd >= 0 {
                libc::close(self.wake_write_fd);
            }
        }
    }
}
