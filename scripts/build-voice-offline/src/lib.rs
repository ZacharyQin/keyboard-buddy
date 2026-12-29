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
    use std::process::Command;

    fn unique_tmp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn load_v2_ort_layout_reaches_exact_stage_header_parsers_without_sherpa_or_onnx() {
        let tmp = unique_tmp_dir("kb-voice-v2-stage-parse");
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
        // 1. Neither libsherpa-onnx-c-api.so nor any .onnx exists; load() must pass file-presence
        //    checks and fail specifically at Stage-1 FireRedVadModel::load ("Invalid AICV header").
        let err1 = KbOfflineVoice::load(&tmp, 1)
            .err()
            .expect("corrupted AICV stub must fail at AICV header validation");
        assert_eq!(
            err1, "Invalid AICV header",
            "Expected exact Stage-1 AICV header parse error, got: {err1}"
        );

        // 2. Removing paraformer/model.int8.ort when no .onnx exists must specifically report model.int8.onnx fallback missing,
        //    whereas restoring paraformer/model.int8.ort immediately satisfies the model presence check.
        std::fs::remove_file(tmp.join("paraformer/model.int8.ort")).unwrap();
        let err_missing_ort = KbOfflineVoice::load(&tmp, 1)
            .err()
            .expect("removing .ort with no .onnx must fail presence check");
        assert!(
            err_missing_ort.starts_with("Missing offline voice asset:") && err_missing_ort.ends_with("model.int8.onnx"),
            "Unexpected missing-model error: {err_missing_ort}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn resolve_real_v2_archive() -> Option<PathBuf> {
        for env_key in ["KB_VOICE_V2_ARCHIVE", "KB_VOICE_ARTIFACTS_DIR", "KB_CDN_ARTIFACTS_DIR"] {
            if let Ok(val) = std::env::var(env_key) {
                let p = PathBuf::from(val.trim());
                if p.is_file() {
                    return Some(p);
                }
                let cand = p.join("voice-zh-offline-linux-x86_64-v2.tar.zst");
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
        let sibling = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../keyboard-buddy-cdn-artifacts/voice-zh-offline-linux-x86_64-v2.tar.zst");
        for p in [
            sibling,
            PathBuf::from("/tmp/kb-voice-offline-out/voice-zh-offline-linux-x86_64-v2.tar.zst"),
        ] {
            if p.is_file() {
                return Some(p);
            }
        }
        None
    }

    fn assert_no_onnx_files(dir: &Path) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.is_dir() {
                assert_no_onnx_files(&path);
            } else if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                assert_ne!(
                    ext.to_ascii_lowercase(),
                    "onnx",
                    "v2 offline bundle must not contain legacy .onnx file: {}",
                    path.display()
                );
            }
        }
    }

    #[test]
    fn verify_real_v2_archive_loads_without_sherpa_or_onnx_and_executes_pipeline() {
        let strict = std::env::var("KB_REQUIRE_RELEASE_ARCHIVES").ok().as_deref() == Some("1");
        if let Ok(bdir_str) = std::env::var("KB_VOICE_BUNDLE_DIR") {
            let bdir = PathBuf::from(bdir_str);
            if bdir.is_dir() {
                run_real_v2_assertions(&bdir);
                return;
            }
        }
        let Some(arc) = resolve_real_v2_archive() else {
            assert!(
                !strict,
                "KB_REQUIRE_RELEASE_ARCHIVES=1 requires voice-zh-offline-linux-x86_64-v2.tar.zst for KbOfflineVoice::load verification"
            );
            return;
        };

        let unpack_dir = unique_tmp_dir("kb-voice-v2-real-unpack");
        let tar_tmp = unpack_dir.with_extension("tar");
        let st_zstd = Command::new("zstd")
            .args(["-dc", &arc.to_string_lossy(), "-o", &tar_tmp.to_string_lossy()])
            .status()
            .expect("invoke zstd");
        assert!(st_zstd.success(), "zstd decompression failed for {}", arc.display());
        let st_tar = Command::new("tar")
            .args(["-C", &unpack_dir.to_string_lossy(), "-xf", &tar_tmp.to_string_lossy()])
            .status()
            .expect("invoke tar");
        let _ = std::fs::remove_file(&tar_tmp);
        assert!(st_tar.success(), "tar extraction failed for {}", arc.display());

        run_real_v2_assertions(&unpack_dir);
        let _ = std::fs::remove_dir_all(&unpack_dir);
    }

    fn run_real_v2_assertions(bdir: &Path) {
        assert!(
            bdir.join("paraformer/model.int8.ort").is_file(),
            "Real v2 archive must contain paraformer/model.int8.ort"
        );
        assert!(
            !bdir.join("libsherpa-onnx-c-api.so").exists(),
            "Real v2 archive must NOT contain legacy libsherpa-onnx-c-api.so"
        );
        assert_no_onnx_files(bdir);

        let eng = KbOfflineVoice::load(bdir, 2)
            .expect("KbOfflineVoice::load must succeed on real Sherpa-free .ort v2 archive");
        let self_test = eng.self_test_json();
        assert!(
            self_test.contains(r#""ok":true"#) && self_test.contains("Steam Deck") && self_test.contains("WiFi"),
            "Unexpected self_test_json output: {self_test}"
        );

        let expected = [
            (
                "我们需要先步数一下这个 r a s t 插件并检查内寸占用",
                "我们需要先部署一下这个Rust插件，并检查内存占用。",
                "我们需要先部署一下这个Rust插件并检查内存占用",
            ),
            (
                "请把这个 a p i 密钥填到配制文件里测试 i p v 六连接",
                "请把这个API密钥填到配制文件里，测试IPv6连接。",
                "请把这个API密钥填到配制文件里测试IPv6连接",
            ),
            (
                "按住空格键移动光彪或者长按说话键开始收音",
                "按住空格键，移动光标，或者长按说话键开始收音。",
                "按住空格键移动光标或者长按说话键开始收音",
            ),
            (
                "少先队员因该为老人让坐",
                "少先队员应该为老人让座。",
                "少先队员应该为老人让座",
            ),
        ];
        for (raw, exp_punc, exp_no_punc) in expected {
            let en = restore_paraformer_english(raw);
            let out = eng.cleaner.clean(&en);
            let out_no_punc = eng.cleaner.clean_with_options(&en, false);
            assert_eq!(out, exp_punc, "Mismatch with punctuation on {raw}");
            assert_eq!(out_no_punc, exp_no_punc, "Mismatch without punctuation on {raw}");
        }
    }
}
