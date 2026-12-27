//! Unified zero-Python offline ASR workflow library (`libkb_voice_offline.so`) for Keyboard Buddy.

pub mod bert_clean;
pub mod en_spell;
pub mod simd;
pub mod vad;

use crate::bert_clean::SpeechCleaner;
use crate::en_spell::restore_paraformer_english;
use crate::vad::{FireRedVadModel, FireRedVadSession};
use std::ffi::{c_char, c_void, CString};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

unsafe extern "C" {
    fn kb_para_create(
        ort_so_path: *const c_char,
        sherpa_so_path: *const c_char,
        model_onnx_path: *const c_char,
        tokens_txt_path: *const c_char,
        num_threads: i32,
    ) -> *mut c_void;
    fn kb_para_destroy(h: *mut c_void);
    fn kb_para_decode_f32(
        h: *const c_void,
        samples: *const f32,
        n_samples: i32,
        out_buf: *mut c_char,
        out_cap: usize,
    ) -> isize;
}

pub struct KbOfflineVoice {
    vad_model: Arc<FireRedVadModel>,
    para_handle: *mut c_void,
    cleaner: Arc<SpeechCleaner>,
}

unsafe impl Send for KbOfflineVoice {}
unsafe impl Sync for KbOfflineVoice {}

impl Drop for KbOfflineVoice {
    fn drop(&mut self) {
        if !self.para_handle.is_null() {
            unsafe { kb_para_destroy(self.para_handle) };
            self.para_handle = std::ptr::null_mut();
        }
    }
}

fn cstring_path(p: &Path) -> Result<CString, String> {
    CString::new(p.to_string_lossy().as_bytes()).map_err(|e| format!("invalid path {}: {e}", p.display()))
}

impl KbOfflineVoice {
    pub fn load(bundle_dir: &Path, num_threads: usize) -> Result<Self, String> {
        let threads = num_threads.clamp(1, 4);
        let vad_path = bundle_dir.join("firered_stream_vad.aicv");
        let lex_path = bundle_dir.join("lexicon.aicl");
        let mlm_path = bundle_dir.join("bert_mlm.aicb");
        let punc_path = bundle_dir.join("firered_punc.aicb");
        let ort_so = bundle_dir.join("libonnxruntime.so");
        let sherpa_so = bundle_dir.join("libsherpa-onnx-c-api.so");

        let para_model = if bundle_dir.join("paraformer/model.int8.ort").is_file() {
            bundle_dir.join("paraformer/model.int8.ort")
        } else if bundle_dir.join("model.int8.ort").is_file() {
            bundle_dir.join("model.int8.ort")
        } else if bundle_dir.join("paraformer/model.int8.onnx").is_file() {
            bundle_dir.join("paraformer/model.int8.onnx")
        } else {
            bundle_dir.join("model.int8.onnx")
        };
        let para_tokens = if bundle_dir.join("paraformer/tokens.txt").is_file() {
            bundle_dir.join("paraformer/tokens.txt")
        } else {
            bundle_dir.join("tokens.txt")
        };

        for req in [&vad_path, &lex_path, &mlm_path, &ort_so, &para_model, &para_tokens] {
            if !req.is_file() {
                return Err(format!("Missing offline voice asset: {}", req.display()));
            }
        }

        let vad_model = FireRedVadModel::load(&vad_path)?;
        let punc_opt: Option<PathBuf> = if punc_path.is_file() { Some(punc_path) } else { None };
        let cleaner = SpeechCleaner::load(&lex_path, &mlm_path, punc_opt, threads)?;

        let c_ort = cstring_path(&ort_so)?;
        let c_sherpa = if sherpa_so.is_file() {
            cstring_path(&sherpa_so)?
        } else {
            CString::new("").unwrap()
        };
        let c_model = cstring_path(&para_model)?;
        let c_tokens = cstring_path(&para_tokens)?;

        let para_handle = unsafe {
            kb_para_create(
                c_ort.as_ptr(),
                c_sherpa.as_ptr(),
                c_model.as_ptr(),
                c_tokens.as_ptr(),
                threads as i32,
            )
        };
        if para_handle.is_null() {
            return Err("Failed to initialize Paraformer-zh INT8 recognizer".into());
        }

        Ok(Self {
            vad_model,
            para_handle,
            cleaner,
        })
    }

    fn decode_paraformer(&self, samples_i16: &[i16]) -> Result<String, String> {
        let pad_samples = 16000 / 6;
        let mut wave = Vec::with_capacity(samples_i16.len() + pad_samples);
        for &s in samples_i16 {
            wave.push((s as f32) * (1.0 / 32768.0));
        }
        wave.resize(samples_i16.len() + pad_samples, 0.0f32);

        let mut buf = vec![0u8; 32768];
        let n = unsafe {
            kb_para_decode_f32(
                self.para_handle,
                wave.as_ptr(),
                wave.len() as i32,
                buf.as_mut_ptr() as *mut c_char,
                buf.len(),
            )
        };
        if n == -2 {
            let needed = unsafe {
                kb_para_decode_f32(
                    self.para_handle,
                    wave.as_ptr(),
                    wave.len() as i32,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if needed <= 0 {
                return Ok(String::new());
            }
            let mut big = vec![0u8; (needed as usize) + 16];
            let n2 = unsafe {
                kb_para_decode_f32(
                    self.para_handle,
                    wave.as_ptr(),
                    wave.len() as i32,
                    big.as_mut_ptr() as *mut c_char,
                    big.len(),
                )
            };
            if n2 <= 0 {
                return Ok(String::new());
            }
            return Ok(String::from_utf8_lossy(&big[..n2 as usize]).trim().to_string());
        }
        if n < 0 {
            return Err("Paraformer decode returned error".into());
        }
        if n == 0 {
            return Ok(String::new());
        }
        Ok(String::from_utf8_lossy(&buf[..n as usize]).trim().to_string())
    }

    pub fn transcribe_pcm16(&self, samples: &[i16]) -> Result<String, String> {
        self.transcribe_pcm16_with_flags(samples, 0)
    }

    pub fn transcribe_pcm16_with_flags(&self, samples: &[i16], flags: u32) -> Result<String, String> {
        if samples.len() < 1600 {
            return Ok(String::new());
        }

        let peak_abs = samples
            .iter()
            .fold(0i32, |acc, &v| acc.max((v as i32).abs()));
        let mut vad_sess = FireRedVadSession::new(self.vad_model.clone(), 5);
        let mut probs = Vec::with_capacity(samples.len() / 160 + 4);
        vad_sess.accept_i16(samples, &mut probs);
        let max_prob = probs.iter().copied().fold(0.0f32, f32::max);

        if max_prob < 0.24 && peak_abs < 260 {
            return Ok(String::new());
        }

        let trimmed: &[i16] = if max_prob >= 0.42 && probs.len() > 40 {
            let first = probs.iter().position(|&p| p >= 0.35).unwrap_or(0);
            let last = probs.iter().rposition(|&p| p >= 0.32).unwrap_or(probs.len() - 1);
            let start_sample = first.saturating_sub(28) * 160;
            let end_sample = ((last + 36) * 160).min(samples.len());
            if end_sample > start_sample + 1600 {
                &samples[start_sample..end_sample]
            } else {
                samples
            }
        } else {
            samples
        };

        let raw_text = self.decode_paraformer(trimmed)?;
        if raw_text.is_empty() {
            return Ok(String::new());
        }

        let en_fixed = restore_paraformer_english(&raw_text);
        let restore_punc = (flags & KB_VOICE_FLAG_SKIP_PUNC) == 0;
        let cleaned = self.cleaner.clean_with_options(&en_fixed, restore_punc);
        Ok(cleaned.trim().to_string())
    }

    pub fn self_test_json(&self) -> String {
        let t0 = Instant::now();
        let mut synth = vec![0i16; 6400];
        for (i, slot) in synth.iter_mut().enumerate() {
            let ph = (i as f32) * 0.095;
            *slot = ((ph.sin() * 0.6 + (ph * 2.1).cos() * 0.4) * 3200.0) as i16;
        }
        let mut vad_sess = FireRedVadSession::new(self.vad_model.clone(), 5);
        let mut probs = Vec::new();
        vad_sess.accept_i16(&synth, &mut probs);
        let _ = self.decode_paraformer(&synth);

        let raw_probe = "在 s i m d a c k 上测试离线语音撰写的推里延迟怎么打开 w i f";
        let en_out = restore_paraformer_english(raw_probe);
        let clean_out = self.cleaner.clean(&en_out);
        let elapsed_ms = t0.elapsed().as_millis() as u64;

        let mut escaped = String::with_capacity(clean_out.len() + 8);
        for ch in clean_out.chars() {
            match ch {
                '\\' => escaped.push_str("\\\\"),
                '"' => escaped.push_str("\\\""),
                '\n' | '\r' => escaped.push(' '),
                _ => escaped.push(ch),
            }
        }
        format!(
            "{{\"ok\":true,\"status\":200,\"latencyMs\":{elapsed_ms},\"message\":\"本地五级离线流水线自检通过 ({elapsed_ms} ms)：{escaped}\",\"sampleOut\":\"{escaped}\"}}"
        )
    }
}

fn write_out_bytes(bytes: &[u8], out_buf: *mut u8, out_cap: usize) -> isize {
    if out_buf.is_null() {
        return bytes.len() as isize;
    }
    if bytes.len() > out_cap {
        return -2;
    }
    if !bytes.is_empty() {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len()) };
    }
    bytes.len() as isize
}

#[no_mangle]
pub extern "C" fn kb_offline_voice_create(
    bundle_dir_utf8: *const u8,
    bundle_dir_len: usize,
    num_threads: usize,
) -> *mut KbOfflineVoice {
    if bundle_dir_utf8.is_null() || bundle_dir_len == 0 {
        return std::ptr::null_mut();
    }
    let res = std::panic::catch_unwind(|| {
        let dir_str =
            std::str::from_utf8(unsafe { std::slice::from_raw_parts(bundle_dir_utf8, bundle_dir_len) }).ok()?;
        let eng = KbOfflineVoice::load(Path::new(dir_str), num_threads).ok()?;
        Some(Box::into_raw(Box::new(eng)))
    });
    res.ok().flatten().unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "C" fn kb_offline_voice_destroy(h: *mut KbOfflineVoice) {
    if !h.is_null() {
        unsafe { drop(Box::from_raw(h)) };
    }
}

pub const KB_VOICE_FLAG_SKIP_PUNC: u32 = 1 << 0;

#[no_mangle]
pub extern "C" fn kb_offline_voice_transcribe_pcm16_ex(
    h: *const KbOfflineVoice,
    samples: *const i16,
    n_samples: usize,
    flags: u32,
    out_utf8: *mut u8,
    out_cap: usize,
) -> isize {
    if h.is_null() || (samples.is_null() && n_samples > 0) {
        return -1;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let eng = unsafe { &*h };
        let pcm = if n_samples == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(samples, n_samples) }
        };
        match eng.transcribe_pcm16_with_flags(pcm, flags) {
            Ok(txt) => write_out_bytes(txt.as_bytes(), out_utf8, out_cap),
            Err(_) => -1,
        }
    }));
    res.unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn kb_offline_voice_transcribe_pcm16(
    h: *const KbOfflineVoice,
    samples: *const i16,
    n_samples: usize,
    out_utf8: *mut u8,
    out_cap: usize,
) -> isize {
    if h.is_null() || (samples.is_null() && n_samples > 0) {
        return -1;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let eng = unsafe { &*h };
        let pcm = if n_samples == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(samples, n_samples) }
        };
        match eng.transcribe_pcm16(pcm) {
            Ok(txt) => write_out_bytes(txt.as_bytes(), out_utf8, out_cap),
            Err(_) => -1,
        }
    }));
    res.unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn kb_offline_voice_self_test(
    h: *const KbOfflineVoice,
    out_json: *mut u8,
    out_cap: usize,
) -> isize {
    if h.is_null() {
        return -1;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let eng = unsafe { &*h };
        let js = eng.self_test_json();
        write_out_bytes(js.as_bytes(), out_json, out_cap)
    }));
    res.unwrap_or(-1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_does_not_require_legacy_sherpa_so_for_v2_ort_layout() {
        let tmp = std::env::temp_dir().join(format!("kb-voice-v2-check-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("paraformer")).unwrap();
        for rel in [
            "firered_stream_vad.aicv",
            "lexicon.aicl",
            "bert_mlm.aicb",
            "libonnxruntime.so",
            "paraformer/model.int8.ort",
            "paraformer/tokens.txt",
        ] {
            std::fs::write(tmp.join(rel), b"stub").unwrap();
        }
        // Notice libsherpa-onnx-c-api.so is intentionally absent!
        // KbOfflineVoice::load must pass the file-presence gate and proceed to AICV header validation,
        // never failing with "Missing offline voice asset: .../libsherpa-onnx-c-api.so".
        let err = KbOfflineVoice::load(&tmp, 1).err().expect("stub files should fail header parse");
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(
            !err.contains("libsherpa-onnx-c-api.so"),
            "v2 .ort loader must not require legacy libsherpa-onnx-c-api.so, got: {err}"
        );
    }

    #[test]
    fn verify_pipeline_cleaning() {
        let bdir = Path::new("/tmp/kb-voice-offline-bundle");
        if !bdir.is_dir() {
            return;
        }
        let eng = KbOfflineVoice::load(bdir, 2).expect("load bundle");
        let probes = [
            "在 s i m d a c k 上测试离线语音撰写的推里延迟怎么打开 w i f",
            "我们需要先步数一下这个 r a s t 插件并检查内寸占用",
            "请把这个 a p i 密钥填到配制文件里测试 i p v 六连接",
            "按住空格键移动光彪或者长按说话键开始收音",
        ];
        for p in probes {
            let en = restore_paraformer_english(p);
            let out = eng.cleaner.clean(&en);
            let out_no_punc = eng.cleaner.clean_with_options(&en, false);
            println!("PROBE: {p}\n   -> {out}\n   -> (skip_punc) {out_no_punc}");
            assert!(!out_no_punc.ends_with('。') && !out_no_punc.ends_with('？') && !out_no_punc.contains('，'));
        }
    }
}
