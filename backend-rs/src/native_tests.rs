use crate::engine_state::{EnglishEngineInstance, EnglishSwipeSession, KEY_1, KEY_BACKSPACE, KEY_SPACE, UiAction};
use crate::ibus_dbus::{extract_content_type_tuple, ibus_lookup_table_variant, ibus_prop_list_variant, ibus_text_variant};
use crate::paths::{KBPaths, VERSION, atomic_write_bytes};
use crate::rime_ffi::{CandidateItem, compute_steam_lookup_window, is_ibus_content_sensitive, merge_bilingual_pinyin_candidates, PinyinRerankResult};
use crate::server::CoreDaemon;
use crate::swipe::{DecodedCandidate, SwipeEngine, canonicalize_trace_and_keys};
use crate::trace_recorder::{AsyncTraceRecorder, get_trace_recording_stats};
use crate::trigger::{TriggerSchmittState, parse_neptune_triggers};
use dbus::arg::messageitem::MessageItem;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

fn make_temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "kb-rust-test-{}-{}-{}",
        tag,
        unsafe { libc::getpid() },
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&p).unwrap();
    p
}

fn make_qwerty_keys(scale: f64, offset_x: f64, offset_y: f64) -> Vec<Value> {
    let rows = [
        ("qwertyuiop", 0.0, 0.0),
        ("asdfghjkl", 25.0, 52.0),
        ("zxcvbnm", 75.0, 104.0),
    ];
    let mut keys = Vec::with_capacity(26);
    for (letters, xo, yo) in rows {
        for (i, ch) in letters.chars().enumerate() {
            keys.push(json!({
                "key": ch.to_string(),
                "x": offset_x + (xo + (i as f64) * 58.0) * scale,
                "y": offset_y + yo * scale,
                "width": 54.0 * scale,
                "height": 44.0 * scale,
            }));
        }
    }
    keys
}

#[test]
fn test_version_and_steam_lookup_window() {
    assert_eq!(VERSION, "0.0.2");
    let cands = vec![
        CandidateItem { text: "手握新风".into(), comment: String::new() },
        CandidateItem { text: "守望先锋".into(), comment: String::new() },
    ];
    let (entries, cursor) = compute_steam_lookup_window(&cands, 1, false, 1, 5);
    assert_eq!(entries.len(), 10);
    assert_eq!(entries[5], "手握新风");
    assert_eq!(entries[6], "守望先锋");
    assert_eq!(cursor, 6);
}

#[test]
fn test_neptune_trigger_schmitt_and_packet_parser() {
    let mut pkt = [0u8; 64];
    pkt[0] = 0x01;
    pkt[2] = 0x09;
    pkt[3] = 0x40;
    // Left = 0, Right = 14000 (~42.7% > 35% threshold)
    pkt[44..46].copy_from_slice(&0u16.to_le_bytes());
    pkt[46..48].copy_from_slice(&14000u16.to_le_bytes());
    let (l, r) = parse_neptune_triggers(&pkt).expect("valid 0x09 packet");
    assert_eq!(l, 0);
    assert_eq!(r, 14000);

    let mut schmitt = TriggerSchmittState::new(35);
    assert_eq!(schmitt.update(0, 14000), vec![("right", true)]);
    // Small dip to 30% (9830 units > 23% off threshold) must NOT bounce!
    assert!(schmitt.update(0, 9830).is_empty());
    // Release below 23% emits clean false edge
    assert_eq!(schmitt.update(0, 4000), vec![("right", false)]);
}

#[test]
fn test_mmap_ptrie_zero_dirty_cache_and_dual_pad_kinematic_decode() {
    let td = make_temp_dir("ptrie-mmap");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, td.join("_home"), td.clone());
    let mut eng = SwipeEngine::new();
    assert!(eng.sync_mandarin(&paths), "baseline Mandarin PTrie should build & mmap");
    assert!(paths.ptrie_cache_file().is_file(), "pinyin-ptrie-v5.bin must exist on disk");
    assert!(eng.is_known_phrase("ni'hao"));
    assert!(eng.is_known_phrase("ren'gong'zhi'neng"));

    // Simulate dual-trackpad ("pads") swipe spelling "ni'hao": right pad n->i, left/right h->a->o
    let keys = make_qwerty_keys(0.65, 120.0, 200.0);
    let key_center = |ch: char| -> (f64, f64) {
        let k = keys.iter().find(|v| v["key"] == ch.to_string()).unwrap();
        (
            k["x"].as_f64().unwrap() + 0.5 * k["width"].as_f64().unwrap(),
            k["y"].as_f64().unwrap() + 0.5 * k["height"].as_f64().unwrap(),
        )
    };
    let (nx, ny) = key_center('n');
    let (ix, iy) = key_center('i');
    let (hx, hy) = key_center('h');
    let (ax, ay) = key_center('a');
    let (ox, oy) = key_center('o');

    let trace = json!({
        "mode": "pads",
        "points": {
            "right": [
                {"x": nx, "y": ny, "t": 0, "seg": 0},
                {"x": 0.5*(nx+ix), "y": 0.5*(ny+iy), "t": 40, "seg": 0},
                {"x": ix, "y": iy, "t": 85, "seg": 0},
                {"x": hx, "y": hy, "t": 150, "seg": 1},
                {"x": ox, "y": oy, "t": 290, "seg": 2}
            ],
            "left": [
                {"x": ax, "y": ay, "t": 215, "seg": 0},
                {"x": ax + 1.0, "y": ay, "t": 235, "seg": 0}
            ]
        }
    });
    let (py_cands, _en_cands) = eng.decode_pinyin_and_bilingual(&paths, &trace, &keys, 6, 5);
    assert!(!py_cands.is_empty(), "dual-pad kinematic PTrie decode must return candidates");
    assert!(
        py_cands.iter().any(|c| c.text == "ni'hao"),
        "expected ni'hao in {:?}",
        py_cands
    );

    // Scale invariance check
    let (_, c1, _) = canonicalize_trace_and_keys(&trace, &keys);
    let keys2 = make_qwerty_keys(1.25, 10.0, 40.0);
    let (_, c2, _) = canonicalize_trace_and_keys(&trace, &keys2);
    assert_eq!(c1, c2);

    let _ = fs::remove_dir_all(&td);
}

#[test]
fn test_bilingual_arbitration_and_english_row_ime_session() {
    let reranked = Some(PinyinRerankResult {
        best_pinyin: "wo'men".into(),
        override_page0: vec!["我们".into(), "我门".into()],
        candidates: vec!["我们".into(), "我门".into()],
        word_skeletons: HashMap::from([("我们".into(), "wo'men".into())]),
    });
    let py = vec![DecodedCandidate {
        text: "wo'men".into(),
        cost: 3.1,
        spatial_cost: 2.4,
        prior_cost: 0.7,
    }];
    let en = vec![DecodedCandidate {
        text: "women".into(),
        cost: 3.2,
        spatial_cost: 2.5,
        prior_cost: 0.7,
    }];
    let fused = merge_bilingual_pinyin_candidates(reranked, &py, &en).unwrap();
    assert_eq!(fused.override_page0[0], "我们");
    assert_eq!(fused.override_page0[1], "women");

    let mut sess = EnglishSwipeSession::new(5);
    let (ac, entries, _) = sess.begin_swipe(&["steam".into(), "stream".into()]);
    assert_eq!(ac, "");
    assert_eq!(entries[0], "steam");
    assert_eq!(sess.select_slot_on_page(0).as_deref(), Some("steam"));
    // Consecutive swipe auto-prepends smart space
    let _ = sess.begin_swipe(&["deck".into()]);
    assert_eq!(sess.select_slot_on_page(0).as_deref(), Some(" deck"));
}

#[test]
fn test_async_trace_recorder_privacy_fuse_and_backfill() {
    let td = make_temp_dir("traces");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, td.join("_home"), td.clone());
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec(&json!({"swipeTraceRecordingEnabled": true})).unwrap().as_slice(),
        0o600,
    )
    .unwrap();

    let rec = AsyncTraceRecorder::new();
    let keys = make_qwerty_keys(1.0, 0.0, 0.0);
    let trace = json!({
        "mode": "touch",
        "points": {"touch": [{"x": 20.0, "y": 20.0, "t": 0}, {"x": 180.0, "y": 60.0, "t": 120}]}
    });

    // Sensitive IBus password context MUST fuse-drop!
    assert!(is_ibus_content_sensitive(8, 0));
    assert!(
        rec.record_swipe_trace(&paths, "pinyin", &trace, &keys, &["你好".into()], "ni'hao", &["ni'hao".into()], true, None, None, None, None)
            .is_none()
    );

    let mut eng = EnglishEngineInstance::new(1, "/org/freedesktop/IBus/Engine/1".into());
    let mut acts = Vec::new();
    let _ = eng.apply_english_swipe(&paths, &rec, &["hello".into(), "world".into()], &mut acts);
    let tid = rec
        .record_swipe_trace(&paths, "en", &trace, &keys, &["hello".into()], "", &[], false, None, None, None, None)
        .expect("trace id");
    eng.attach_recorded_trace(Some(tid));
    // Press slot 1 ('1' keyval with keycode 2) -> accepts trace asynchronously
    assert!(eng.on_process_key_event(&paths, &rec, KEY_1, 2, 0, &mut acts));
    rec.flush();
    let stats = get_trace_recording_stats(&paths);
    assert_eq!(stats.record_count, 1);
    assert_eq!(stats.accepted_count, 1);

    // Immediate Backspace after commit rejects last committed trace!
    let _ = eng.on_process_key_event(&paths, &rec, KEY_BACKSPACE, 14, 0, &mut acts);
    rec.flush();
    let stats2 = get_trace_recording_stats(&paths);
    assert_eq!(stats2.accepted_count, 0);

    let _ = fs::remove_dir_all(&td);
}

#[test]
fn test_ibus_dbus_variant_marshaling_and_ipc_ping() {
    let _t = ibus_text_variant("手握新风");
    let _lt = ibus_lookup_table_variant(5, 0, true, false, 0, &["手握新风".into()]);
    let _pl = ibus_prop_list_variant(true, true);
    let ct = MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::UInt32(8),
        MessageItem::UInt32(0),
    ])));
    assert_eq!(extract_content_type_tuple(&ct), Some((8, 0)));
    let _ = KEY_SPACE;

    let td = make_temp_dir("daemon-ipc");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, td.join("_home"), td.clone());
    let mut daemon = CoreDaemon::new(paths, false);
    let pong = daemon.handle_ipc_request(&json!({"action": "ping"}));
    assert_eq!(pong["ok"], json!(true));
    assert_eq!(pong["backend"], json!("rust"));
    let _ = fs::remove_dir_all(&td);
}


#[test]
fn test_voice_spectrum_wav_and_openai_compat_multipart_pipeline() {
    use crate::paths::{KBPaths, atomic_write_bytes};
    use crate::voice::{
        ResolvedVoiceConfig, VOICE_SAMPLE_RATE, VoiceEngine, compute_voice_spectrum,
        encode_wav_s16le_mono, mask_api_key, parse_speech_models_payload, transcribe_wav_http,
    };
    use std::io::{Read, Write};
    use std::net::TcpListener;

    // 1. API key masking never leaks full token, and /v1/models parser extracts ONLY speech/ASR models
    assert_eq!(mask_api_key(""), "");
    assert_eq!(mask_api_key("sk-1234567890abcdef"), "sk-••••cdef");

    let mixed_catalog = r#"{
      "object": "list",
      "data": [
        {"id": "gpt-5.4", "object": "model", "owned_by": "openai"},
        {"id": "gpt-4o-mini-tts", "object": "model", "owned_by": "openai"},
        {"id": "text-embedding-3-large", "object": "model", "owned_by": "openai"},
        {"id": "gpt-4o-audio-preview", "object": "model", "owned_by": "openai"},
        {"id": "gpt-4o-mini-transcribe", "object": "model", "owned_by": "openai"},
        {"id": "whisper-1", "object": "model", "owned_by": "openai"},
        {"id": "acme-speech/transcribe-clean", "object": "model", "owned_by": "acme-speech"},
        {"id": "custom-sensevoice-small", "object": "model", "type": "audio_transcription"}
      ]
    }"#;
    let (speech_models, total_n) = parse_speech_models_payload("openai_compat", mixed_catalog);
    assert_eq!(total_n, 8);
    let ids: Vec<&str> = speech_models
        .iter()
        .filter_map(|m| m.get("id").and_then(|v| v.as_str()))
        .collect();
    assert_eq!(
        ids,
        vec![
            "gpt-4o-mini-transcribe",
            "whisper-1",
            "acme-speech/transcribe-clean",
            "custom-sensevoice-small"
        ]
    );

    let eleven_catalog = r#"[
      {"model_id": "eleven_multilingual_v2", "can_do_text_to_speech": true, "can_do_speech_to_text": false},
      {"model_id": "scribe_v2", "name": "Scribe v2", "can_do_text_to_speech": false, "can_do_speech_to_text": true}
    ]"#;
    let (el_models, el_total) = parse_speech_models_payload("elevenlabs", eleven_catalog);
    assert_eq!(el_total, 2);
    let el_ids: Vec<&str> = el_models
        .iter()
        .filter_map(|m| m.get("id").and_then(|v| v.as_str()))
        .collect();
    assert_eq!(el_ids, vec!["scribe_v2", "scribe_v1"]);

    // 2. 8-band Goertzel spectrum distinguishes low-frequency vowel fundamental (280 Hz) from high sibilant (3600 Hz)
    let low_wave: Vec<i16> = (0..512)
        .map(|i| {
            let t = (i as f32) / (VOICE_SAMPLE_RATE as f32);
            ((2.0 * std::f32::consts::PI * 280.0 * t).sin() * 14000.0) as i16
        })
        .collect();
    let high_wave: Vec<i16> = (0..512)
        .map(|i| {
            let t = (i as f32) / (VOICE_SAMPLE_RATE as f32);
            ((2.0 * std::f32::consts::PI * 3600.0 * t).sin() * 14000.0) as i16
        })
        .collect();
    let (lvl_lo, bands_lo) = compute_voice_spectrum(&low_wave);
    let (lvl_hi, bands_hi) = compute_voice_spectrum(&high_wave);
    assert!(lvl_lo > 0.35 && lvl_hi > 0.35);
    assert!(bands_lo[1] > bands_lo[6] * 3.0, "280Hz must dominate band 1: {:?}", bands_lo);
    assert!(bands_hi[6] > bands_hi[1] * 3.0, "3600Hz must dominate band 6: {:?}", bands_hi);

    // 2b. Real human speech dynamic range: silence -> whisper -> normal -> loud scales level & bands monotonically
    let make_speech = |amp: f32| -> Vec<i16> {
        (0..512)
            .map(|i| {
                let t = (i as f32) / (VOICE_SAMPLE_RATE as f32);
                let v = 0.50 * (2.0 * std::f32::consts::PI * 195.0 * t).sin()
                    + 0.32 * (2.0 * std::f32::consts::PI * 585.0 * t).sin()
                    + 0.18 * (2.0 * std::f32::consts::PI * 1560.0 * t).sin();
                (v * amp * 32767.0).clamp(-32767.0, 32767.0) as i16
            })
            .collect()
    };
    let (lvl_sil, bands_sil) = compute_voice_spectrum(&make_speech(0.0004));
    let (lvl_whisp, bands_whisp) = compute_voice_spectrum(&make_speech(0.012));
    let (lvl_norm, bands_norm) = compute_voice_spectrum(&make_speech(0.045));
    let (lvl_loud, bands_loud) = compute_voice_spectrum(&make_speech(0.160));
    assert_eq!(lvl_sil, 0.0);
    assert_eq!(bands_sil, [0.0; 8]);
    assert!(
        lvl_whisp > 0.10 && lvl_norm > lvl_whisp + 0.18 && lvl_loud > lvl_norm + 0.22,
        "speech RMS must scale level monotonically: whisp={lvl_whisp}, norm={lvl_norm}, loud={lvl_loud}",
    );
    let peak_whisp = bands_whisp.into_iter().fold(0.0f32, f32::max);
    let peak_norm = bands_norm.into_iter().fold(0.0f32, f32::max);
    let peak_loud = bands_loud.into_iter().fold(0.0f32, f32::max);
    assert!(
        peak_whisp > 0.08 && peak_norm > peak_whisp + 0.15 && peak_loud > peak_norm + 0.20,
        "formant bands must scale with speech volume instead of collapsing to 0: {peak_whisp} -> {peak_norm} -> {peak_loud}",
    );

    // 3. WAV encoder emits valid 44-byte RIFF/WAVE s16le mono payload
    let wav = encode_wav_s16le_mono(&low_wave, VOICE_SAMPLE_RATE);
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(wav.len(), 44 + low_wave.len() * 2);

    // 4. Local mock OpenAI-compatible HTTP server verifies Bearer auth, zero Origin header, and multipart WAV
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock ASR server");
    let port = listener.local_addr().unwrap().port();
    let server_handle = std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().expect("accept curl");
        sock.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match sock.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    let s = String::from_utf8_lossy(&buf);
                    if s.contains("RIFF") && s.ends_with("--\r\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let req_str = String::from_utf8_lossy(&buf).to_string();
        assert!(req_str.starts_with("POST /v1/audio/transcriptions "), "req={req_str}");
        assert!(req_str.contains("Authorization: Bearer test-gateway-secret-key"));
        assert!(!req_str.to_ascii_lowercase().contains("\norigin:"), "must never send Origin header to ASR gateway");
        assert!(req_str.contains("acme-speech/transcribe-clean"));

        let body = r#"{"text":"你好 Steam Deck 语音输入"}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = sock.write_all(resp.as_bytes());
    });

    let tmp_dir = std::env::temp_dir().join(format!("kb-voice-test-{}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp_dir.join("_home"), tmp_dir.clone());

    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_string(&serde_json::json!({
            "voice": {
                "enabled": true,
                "provider": "openai_compat",
                "baseUrl": format!("http://127.0.0.1:{port}/v1"),
                "model": "acme-speech/transcribe-clean"
            }
        }))
        .unwrap()
        .as_bytes(),
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &paths.voice_secret_file(),
        br#"{"apiKey":"test-gateway-secret-key"}"#,
        0o600,
    )
    .unwrap();

    let cfg = ResolvedVoiceConfig::load(&paths, None);
    let text = transcribe_wav_http(&cfg, &tmp_dir, 42, &wav).expect("transcribe via mock OpenAI-compatible gateway");
    assert_eq!(text, "你好 Steam Deck 语音输入");
    server_handle.join().unwrap();

    // 5. Privacy fuse blocks voice_start in sensitive password fields
    let mut eng = VoiceEngine::new();
    let blocked = eng.start_session(&paths, true, crate::voice::VoiceInputContext::Prose, None);
    assert_eq!(blocked.get("ok").and_then(|v| v.as_bool()), Some(false));

    let _ = std::fs::remove_dir_all(&tmp_dir);
}


#[test]
fn test_offline_voice_dual_mode_guard_and_live_bundle_if_present() {
    use crate::voice::{
        ResolvedVoiceConfig, VoiceEngine, is_offline_voice_bundle_ready,
    };

    let tmp_dir = std::env::temp_dir().join(format!("kb-offline-voice-test-{}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp_dir.join("_home"), tmp_dir.clone());

    // Without bundle or API key, mode defaults to "local" and blocks start_session cleanly
    let cfg_def = ResolvedVoiceConfig::load(&paths, None);
    assert_eq!(cfg_def.mode, "local");
    assert!(!is_offline_voice_bundle_ready(&paths));

    let mut eng = VoiceEngine::new();
    let missing_res = eng.start_session(&paths, false, crate::voice::VoiceInputContext::Search, Some(vec![0i16; 3200]));
    assert_eq!(missing_res.get("ok").and_then(|v| v.as_bool()), Some(false));
    let st_err = eng.test_offline_workflow(&paths);
    assert_eq!(st_err.get("ok").and_then(|v| v.as_bool()), Some(false));

    // If staged Option A v2 (.ort) or v1 bundle exists, hardlink and verify full 5-stage self-test!
    let staged_v2 = std::path::Path::new("/tmp/kb-voice-offline-v2-stage");
    let staged_v1 = std::path::Path::new("/tmp/kb-voice-offline-bundle");
    let staged_opt = if staged_v2.join("libonnxruntime.so").is_file() {
        Some(staged_v2)
    } else if staged_v1.join("libonnxruntime.so").is_file() {
        Some(staged_v1)
    } else {
        None
    };
    if let Some(staged) = staged_opt {
        let dst = paths.bundles_dir().join("voice-zh-offline");
        std::fs::create_dir_all(dst.join("paraformer")).unwrap();
        for rel in [
            "libonnxruntime.so",
            "firered_stream_vad.aicv",
            "lexicon.aicl",
            "bert_mlm.aicb",
            "firered_punc.aicb",
            "paraformer/model.int8.ort",
            "paraformer/model.int8.onnx",
            "paraformer/tokens.txt",
        ] {
            if !staged.join(rel).is_file() {
                continue;
            }
            let s = staged.join(rel);
            let d = dst.join(rel);
            if std::fs::hard_link(&s, &d).is_err() {
                std::fs::copy(&s, &d).unwrap();
            }
        }
        assert!(is_offline_voice_bundle_ready(&paths));
        let mut seen_stages: Vec<u64> = Vec::new();
        let mut saw_released = false;
        let st_ok = eng.test_offline_workflow_with_telemetry(&paths, &mut |snap| {
            if let Some(a) = snap.get("activeStage").and_then(|v| v.as_u64()) {
                seen_stages.push(a);
            }
            if snap.get("released").and_then(|v| v.as_bool()) == Some(true) {
                saw_released = true;
            }
        });
        assert_eq!(st_ok.get("ok").and_then(|v| v.as_bool()), Some(true), "self_test={st_ok}");
        assert_eq!(seen_stages, vec![1, 2, 3, 4, 5, 0], "seen_stages={seen_stages:?}");
        assert!(saw_released, "expected final telemetry snapshot to report released=true");
        let sample = st_ok.get("sampleOut").and_then(|v| v.as_str()).unwrap_or("");
        assert!(sample.contains("Steam Deck") && sample.contains("转写") && sample.contains("推理") && sample.contains("WiFi"), "sample={sample}");
        eng.on_reload_state(&paths);
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}


#[test]
fn test_dev_voice_raw_wav_recording_and_prerelease_cleanup() {
    use crate::voice::{
        ResolvedVoiceConfig, VOICE_SAMPLE_RATE, clear_dev_voice_recordings,
        encode_wav_s16le_mono, get_dev_voice_recording_stats, record_dev_voice_utterance,
    };

    let tmp_dir = std::env::temp_dir().join(format!("kb-voice-dev-rec-{}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp_dir.join("_home"), tmp_dir.clone());

    let default_cfg = ResolvedVoiceConfig::load(&paths, None);
    assert!(!default_cfg.dev_recording_enabled, "devRecordingEnabled defaults to false for production privacy");
    let opt_in = serde_json::json!({"devRecordingEnabled": true});
    let cfg = ResolvedVoiceConfig::load(&paths, opt_in.as_object());
    assert!(cfg.dev_recording_enabled);

    let pcm: Vec<i16> = (0..4000).map(|i| ((i * 37) % 9000 - 4500) as i16).collect();
    let wav = encode_wav_s16le_mono(&pcm, VOICE_SAMPLE_RATE);
    record_dev_voice_utterance(
        &paths,
        &cfg,
        77,
        crate::voice::VoiceInputContext::Search,
        250,
        pcm.len(),
        &wav,
        145,
        &Ok("测试开发期原始语音留存".to_string()),
    );

    let st1 = get_dev_voice_recording_stats(&paths);
    assert_eq!(st1.get("count").and_then(|v| v.as_u64()), Some(1));
    assert!(st1.get("bytes").and_then(|v| v.as_u64()).unwrap_or(0) > 8000);
    let manifest_txt = std::fs::read_to_string(paths.voice_dev_manifest_file()).expect("voice-recordings-v1.jsonl");
    assert!(manifest_txt.contains("测试开发期原始语音留存"));
    assert!(manifest_txt.contains("\"sessionId\":77"));
    assert!(manifest_txt.contains("\"inputContext\":\"search\""));

    clear_dev_voice_recordings(&paths);
    let st2 = get_dev_voice_recording_stats(&paths);
    assert_eq!(st2.get("count").and_then(|v| v.as_u64()), Some(0));
    assert!(!paths.voice_dev_traces_dir().exists());

    let _ = std::fs::remove_dir_all(&tmp_dir);
}


#[test]
fn test_openai_compat_transcription_models_discovery_payload() {
    use crate::voice::parse_speech_models_payload;

    let gateway_payload = r#"{"data":[
        {"created":0,"display_name":"Acme Speech Clean (Qwen3 + BERT-2026)","id":"acme-speech/transcribe-clean","kind":"transcription","name":"Acme Speech Clean (Qwen3 + BERT-2026)","object":"model","owned_by":"acme-speech","type":"model"},
        {"created":0,"display_name":"Acme Speech Raw","id":"acme-speech/transcribe-raw","kind":"transcription","name":"Acme Speech Raw","object":"model","owned_by":"acme-speech","type":"model"}
    ]}"#;
    let (models, total) = parse_speech_models_payload("openai_compat", gateway_payload);
    assert_eq!(total, 2);
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["id"], "acme-speech/transcribe-clean");
    assert_eq!(models[0]["audioTagged"], true);
    assert!(
        models[0]["label"]
            .as_str()
            .unwrap_or("")
            .contains("Acme Speech Clean (Qwen3 + BERT-2026)")
    );
    assert_eq!(models[1]["id"], "acme-speech/transcribe-raw");
    assert_eq!(models[1]["audioTagged"], true);
}


#[test]
fn test_voice_input_context_punctuation_normalization() {
    use crate::voice::{VoiceInputContext, normalize_voice_text_for_context};

    // 1. Search mode: strips trailing periods/question marks, converts internal pauses to spaces, keeps titles/numbers intact
    assert_eq!(
        normalize_voice_text_for_context("黑神话悟空。", VoiceInputContext::Search),
        "黑神话悟空"
    );
    assert_eq!(
        normalize_voice_text_for_context("艾尔登法环，黄金树幽影。", VoiceInputContext::Search),
        "艾尔登法环 黄金树幽影"
    );
    assert_eq!(
        normalize_voice_text_for_context("Warhammer 40,000.", VoiceInputContext::Search),
        "Warhammer 40,000"
    );
    assert_eq!(
        normalize_voice_text_for_context("S.T.A.L.K.E.R.", VoiceInputContext::Search),
        "S.T.A.L.K.E.R."
    );
    assert_eq!(
        normalize_voice_text_for_context("赛博朋克2077？", VoiceInputContext::Search),
        "赛博朋克2077"
    );
    assert!(VoiceInputContext::Search.skips_offline_punc());

    // 2. Literal mode: fixes Chinese fullwidth dot/colon between ASCII tokens and strips sentence-final punctuation
    assert_eq!(
        normalize_voice_text_for_context("192。168。1。1：8080。", VoiceInputContext::Literal),
        "192.168.1.1:8080"
    );
    assert_eq!(
        normalize_voice_text_for_context("https：//github。com/ValveSoftware。", VoiceInputContext::Literal),
        "https://github.com/ValveSoftware"
    );
    assert!(VoiceInputContext::Literal.skips_offline_punc());

    // 3. Browser mode: strips trailing period ONLY on isolated short search terms, preserving prose reviews & chat
    assert_eq!(
        normalize_voice_text_for_context("黑神话悟空。", VoiceInputContext::Browser),
        "黑神话悟空"
    );
    assert_eq!(
        normalize_voice_text_for_context("博德之门3。", VoiceInputContext::Browser),
        "博德之门3"
    );
    assert_eq!(
        normalize_voice_text_for_context("Elden Ring.", VoiceInputContext::Browser),
        "Elden Ring"
    );
    assert_eq!(
        normalize_voice_text_for_context("这个游戏优化很好，在掌机上能稳定六十帧。", VoiceInputContext::Browser),
        "这个游戏优化很好，在掌机上能稳定六十帧。"
    );
    assert_eq!(
        normalize_voice_text_for_context("好玩吗？", VoiceInputContext::Browser),
        "好玩吗？"
    );
    assert_eq!(
        normalize_voice_text_for_context("我已经通关了。", VoiceInputContext::Browser),
        "我已经通关了。"
    );
    assert_eq!(
        normalize_voice_text_for_context("好的。", VoiceInputContext::Browser),
        "好的。"
    );
    assert!(!VoiceInputContext::Browser.skips_offline_punc());

    // 4. Prose mode: preserves full punctuation untouched
    assert_eq!(
        normalize_voice_text_for_context("好的。", VoiceInputContext::Prose),
        "好的。"
    );
    assert_eq!(
        normalize_voice_text_for_context("走，上号开黑。", VoiceInputContext::Prose),
        "走，上号开黑。"
    );
    assert!(!VoiceInputContext::Prose.skips_offline_punc());
}


#[test]
fn test_lan_input_ephemeral_http_keepalive_delta_and_keys() {
    use crate::paths::KBPaths;
    use crate::server::CoreDaemon;
    use serde_json::{Value, json};
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::Duration;

    let tmp = std::env::temp_dir().join(format!("kb-lan-test-{}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp.join("_home"), tmp.clone());
    let mut daemon = CoreDaemon::new(paths, false);

    // 1. Initially 0 active session / 0 listening port
    let st0 = daemon.handle_ipc_request(&json!({"action": "lan_input_status"}));
    assert_eq!(st0["active"], false);
    assert_eq!(st0["port"], 0);

    // 2. Start ephemeral local-bound LAN session
    let st1 = daemon.handle_ipc_request(&json!({
        "action": "lan_input_start",
        "bindLocalOnly": true,
        "ttlSeconds": 120,
        "locale": "zh-cn"
    }));
    assert_eq!(st1["ok"], true);
    assert_eq!(st1["active"], true);
    let port = st1["port"].as_u64().unwrap() as u16;
    assert!(port > 0);
    let url = st1["url"].as_str().unwrap().to_string();
    let token_path = url.split(&format!("127.0.0.1:{port}")).nth(1).unwrap().to_string();

    // 3. Wrong token returns 404 Not Found
    {
        let mut bad = TcpStream::connect(("127.0.0.1", port)).unwrap();
        bad.write_all(b"GET /i/00000000000000000000000000000000 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut resp = String::new();
        bad.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 404"));
    }

    // 4. Persistent HTTP/1.1 Keep-Alive connection: GET page + stream sequential deltas & keys on ONE TCP socket!
    {
        let mut conn = TcpStream::connect(("127.0.0.1", port)).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();

        let read_one_http = |s: &mut TcpStream| -> (String, Vec<u8>) {
            let mut buf = Vec::new();
            let mut byte = [0u8; 1];
            loop {
                s.read_exact(&mut byte).unwrap();
                buf.push(byte[0]);
                if buf.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            let hdr = String::from_utf8_lossy(&buf).to_string();
            let clen = hdr
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let mut body = vec![0u8; clen];
            if clen > 0 {
                s.read_exact(&mut body).unwrap();
            }
            (hdr, body)
        };

        // GET companion HTML
        let get_req = format!("GET {token_path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n");
        conn.write_all(get_req.as_bytes()).unwrap();
        let (hdr_html, body_html) = read_one_http(&mut conn);
        assert!(hdr_html.starts_with("HTTP/1.1 200 OK"));
        let html_str = String::from_utf8(body_html).unwrap();
        assert!(html_str.contains("compositionend"));
        assert!(html_str.contains("data-rkey=\"Enter\""));

        // Stream 4 actions back-to-back over the exact same TCP socket
        let payloads = [
            json!({"op": "delta", "bs": 0, "text": "你", "sensitive": false}),
            json!({"op": "delta", "bs": 0, "text": "好", "sensitive": false}),
            json!({"op": "key", "key": "ArrowLeft", "count": 2}),
            json!({"op": "key", "key": "Backspace", "count": 1}),
            json!({"op": "key", "key": "Enter", "count": 1}),
        ];
        for p in &payloads {
            let b = serde_json::to_vec(p).unwrap();
            let post = format!(
                "POST {token_path}/act HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n",
                b.len()
            );
            conn.write_all(post.as_bytes()).unwrap();
            conn.write_all(&b).unwrap();
            let (h, rb) = read_one_http(&mut conn);
            assert!(h.starts_with("HTTP/1.1 200 OK"));
            let rv: Value = serde_json::from_slice(&rb).unwrap();
            assert_eq!(rv["ok"], true);
        }
    }

    // Verify FIFO event queue & peerConnected status
    let st2 = daemon.handle_ipc_request(&json!({"action": "lan_input_status"}));
    assert_eq!(st2["peerConnected"], true);
    assert_eq!(st2["opsCount"], 5);

    let evs = daemon.lan_input.drain_events();
    let summary: Vec<String> = evs
        .into_iter()
        .filter_map(|e| match e {
            crate::lan_input::LanInputWorkerEvent::Delta { bs, text, .. } => Some(format!("D:{bs}:{text}")),
            crate::lan_input::LanInputWorkerEvent::Key { key, count, .. } => Some(format!("K:{key}:{count}")),
            _ => None,
        })
        .collect();
    assert_eq!(
        summary,
        vec!["D:0:你", "D:0:好", "K:ArrowLeft:2", "K:Backspace:1", "K:Enter:1"]
    );

    // 5. Stop session immediately closes listening port
    let st3 = daemon.handle_ipc_request(&json!({"action": "lan_input_stop"}));
    assert_eq!(st3["active"], false);
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn lan_input_v2_pin_pairing_lockdown_and_safe_config_isolation() {
    use crate::paths::{KBPaths, atomic_write_bytes, load_state};
    use crate::server::CoreDaemon;
    use serde_json::{Value, json};
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    let uniq = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = std::env::temp_dir().join(format!("kb-lan-v2-test-{uniq}"));
    std::fs::create_dir_all(&tmp).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp.join("_home"), tmp.clone());

    // Seed a real voice-secret.json and voice baseUrl to prove 100% physical secret isolation
    atomic_write_bytes(
        &paths.voice_secret_file(),
        br#"{"apiKey":"sk-super-secret-do-not-leak-9999"}"#,
        0o600,
    )
    .unwrap();
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec_pretty(&json!({
            "schemaVersion": 1,
            "enabled": true,
            "cdnBaseUrl": "https://private-cdn.internal/kb",
            "voice": {
                "enabled": false,
                "mode": "online",
                "baseUrl": "https://private-asr.internal/v1"
            }
        }))
        .unwrap()
        .as_slice(),
        0o600,
    )
    .unwrap();

    let mut daemon = CoreDaemon::new(paths.clone(), false);
    let st = daemon.handle_ipc_request(&json!({
        "action": "lan_input_start",
        "bindLocalOnly": true,
        "ttlSeconds": 120,
        "locale": "zh-cn",
    }));
    assert_eq!(st["ok"], true);
    let port = st["port"].as_u64().unwrap() as u16;
    let pin = st["pin"].as_str().unwrap().to_string();
    assert_eq!(pin.len(), 4);
    assert!(pin.chars().all(|c| c.is_ascii_digit()));

    let http_call = |method: &str, path: &str, body_opt: Option<Value>| -> (String, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let body_bytes = body_opt
            .map(|v| serde_json::to_vec(&v).unwrap())
            .unwrap_or_default();
        let req = if body_bytes.is_empty() {
            format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        } else {
            format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_bytes.len()
            )
        };
        s.write_all(req.as_bytes()).unwrap();
        if !body_bytes.is_empty() {
            s.write_all(&body_bytes).unwrap();
        }
        let mut raw = String::new();
        s.read_to_string(&mut raw).unwrap();
        let (h, b) = raw.split_once("\r\n\r\n").unwrap();
        (h.to_string(), b.to_string())
    };

    // 1. GET / serves PIN gate page without leaking token
    let (h_root, b_root) = http_call("GET", "/", None);
    assert!(h_root.starts_with("HTTP/1.1 200 OK"));
    assert!(b_root.contains("pinInput"));
    assert!(!b_root.contains("/i/"));

    // 2. Correct PIN exchanges for redirect /i/<token>
    let wrong_pin = if pin == "0000" { "9999" } else { "0000" };
    let (h_bad1, b_bad1) = http_call("POST", "/pair", Some(json!({"pin": wrong_pin})));
    assert!(h_bad1.starts_with("HTTP/1.1 403"));
    let v_bad1: Value = serde_json::from_str(&b_bad1).unwrap();
    assert_eq!(v_bad1["remainingAttempts"], 4);

    let (h_pair, b_pair) = http_call("POST", "/pair", Some(json!({"pin": pin})));
    assert!(h_pair.starts_with("HTTP/1.1 200 OK"));
    let v_pair: Value = serde_json::from_str(&b_pair).unwrap();
    let tok_path = v_pair["redirect"].as_str().unwrap().to_string();
    assert!(tok_path.starts_with("/i/"));

    // 3. v2 HTML removes Forward Delete button from UI while offering Live/Draft, 2D pad, Inverted-T, and Tuner
    let (h_page, b_page) = http_call("GET", &tok_path, None);
    assert!(h_page.starts_with("HTTP/1.1 200 OK"));
    assert!(b_page.contains("data-mode=\"live\""));
    assert!(b_page.contains("data-mode=\"draft\""));
    assert!(b_page.contains("id=\"pad2d\""));
    assert!(b_page.contains("id=\"invT\""));
    assert!(b_page.contains("id=\"viewTuner\""));
    assert!(b_page.contains("id=\"deckStage\""));
    assert!(b_page.contains("kb-ico-float-card"));
    assert!(b_page.contains("-webkit-text-security:disc"));
    assert!(b_page.contains("e.keyCode===229"));
    assert!(!b_page.contains("type=\"password\""));
    assert!(!b_page.contains("type=\"range\""));
    assert!(!b_page.contains("data-rkey=\"Delete\""));

    // 4. GET & POST /config strictly isolate secrets while hot-updating whitelisted appearance & pillars
    let (h_cfg0, b_cfg0) = http_call("GET", &format!("{tok_path}/config"), None);
    assert!(h_cfg0.starts_with("HTTP/1.1 200 OK"));
    assert!(!b_cfg0.contains("sk-super-secret"));
    assert!(!b_cfg0.contains("private-asr.internal"));
    assert!(!b_cfg0.contains("private-cdn.internal"));
    let v_cfg0: Value = serde_json::from_str(&b_cfg0).unwrap();
    assert_eq!(v_cfg0["config"]["pillars"]["swipeCanEnable"], false);
    assert_eq!(v_cfg0["config"]["pillars"]["voiceCanEnable"], true);

    let en_dir = paths.bundles_dir().join("swipe-en-lexicon");
    std::fs::create_dir_all(&en_dir).unwrap();
    std::fs::write(en_dir.join("en.json"), r#"{"version":"v1","entries":[["deck",10]]}"#).unwrap();

    let (h_cfg1, b_cfg1) = http_call(
        "POST",
        &format!("{tok_path}/config"),
        Some(json!({
            "preset": "phone-compact",
            "appearance": { "widthPct": 62, "keyHeightPx": 40, "themeId": "kb-slate-glass" },
            "pillars": { "swipeEnabled": true, "spaceCursorEnabled": false, "voiceEnabled": true },
            "apiKey": "sk-attacker-overwrite",
            "cdnBaseUrl": "https://evil.example/payload"
        })),
    );
    assert!(h_cfg1.starts_with("HTTP/1.1 200 OK"));
    let v_cfg1: Value = serde_json::from_str(&b_cfg1).unwrap();
    assert_eq!(v_cfg1["config"]["appearance"]["floating"], true);
    assert_eq!(v_cfg1["config"]["appearance"]["widthPct"], 62);
    assert_eq!(v_cfg1["config"]["appearance"]["keyHeightPx"], 40);
    assert_eq!(v_cfg1["config"]["appearance"]["themeId"], "kb-slate-glass");
    assert_eq!(v_cfg1["config"]["pillars"]["swipeEnabled"], true);
    assert_eq!(v_cfg1["config"]["pillars"]["spaceCursorEnabled"], false);
    assert_eq!(v_cfg1["config"]["pillars"]["voiceEnabled"], true);

    // Secret file & sensitive URLs remain 100% untouched
    let secret_after = std::fs::read_to_string(paths.voice_secret_file()).unwrap();
    assert_eq!(secret_after, r#"{"apiKey":"sk-super-secret-do-not-leak-9999"}"#);
    let state_after = load_state(&paths);
    assert_eq!(state_after["cdnBaseUrl"], "https://private-cdn.internal/kb");
    assert_eq!(state_after["voice"]["baseUrl"], "https://private-asr.internal/v1");
    assert_eq!(state_after["voice"]["enabled"], true);

    let evs = daemon.lan_input.drain_events();
    assert!(evs.iter().any(|e| matches!(e, crate::lan_input::LanInputWorkerEvent::ConfigUpdated { .. })));

    // 5. 5 consecutive wrong PIN guesses lock and shut down the listener immediately
    for expected_rem in [4, 3, 2, 1, 0] {
        let (hdr, body) = http_call("POST", "/pair", Some(json!({"pin": wrong_pin})));
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["remainingAttempts"], expected_rem);
        if expected_rem == 0 {
            assert!(hdr.starts_with("HTTP/1.1 423"));
            assert_eq!(v["locked"], true);
        } else {
            assert!(hdr.starts_with("HTTP/1.1 403"));
        }
    }
    std::thread::sleep(Duration::from_millis(60));
    let st_locked = daemon.handle_ipc_request(&json!({"action": "lan_input_status"}));
    assert_eq!(st_locked["active"], false);
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());

    let _ = std::fs::remove_dir_all(&tmp);
}


#[test]
fn lan_input_fixed_port_and_bookmark_persistence_across_sessions() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::paths::{KBPaths, load_state};
    use crate::server::CoreDaemon;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::os::unix::fs::PermissionsExt;

    let tmp = std::env::temp_dir().join(format!("kb-lan-bm-test-{}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp.join("_home"), tmp.clone());
    let mut daemon = CoreDaemon::new(paths.clone(), false);

    // Pick a free loopback port >= 1024 to test deterministic fixed-port + bookmark reuse
    let chosen_port = {
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        probe.local_addr().unwrap().port()
    };

    // Session 1: persistBookmark=true stores 0o600 lan-bookmark.json without polluting state.json
    let st1 = daemon.handle_ipc_request(&json!({
        "action": "lan_input_start",
        "bindLocalOnly": true,
        "persistBookmark": true,
        "preferredPort": chosen_port,
        "ttlSeconds": 120,
        "locale": "zh-cn"
    }));
    assert_eq!(st1["ok"], true);
    assert_eq!(st1["active"], true);
    let port1 = st1["port"].as_u64().unwrap() as u16;
    assert_eq!(port1, chosen_port);
    let url1 = st1["url"].as_str().unwrap().to_string();
    let path1 = url1.split(&format!("127.0.0.1:{port1}")).nth(1).unwrap().to_string();

    let bm_meta = std::fs::metadata(paths.lan_bookmark_file()).unwrap();
    assert_eq!(bm_meta.permissions().mode() & 0o777, 0o600);
    let state_map = load_state(&paths);
    assert!(state_map.get("lanInputToken").is_none());

    // Stop session 1 -> socket closes completely (0 open port when QAM toggle is OFF)
    let st_off = daemon.handle_ipc_request(&json!({"action": "lan_input_stop"}));
    assert_eq!(st_off["active"], false);
    assert!(TcpStream::connect(("127.0.0.1", port1)).is_err());

    // Session 2: omit preferredPort -> automatically reuses persisted port & persisted bookmark URL!
    let st2 = daemon.handle_ipc_request(&json!({
        "action": "lan_input_start",
        "bindLocalOnly": true,
        "persistBookmark": true,
        "ttlSeconds": 120,
        "locale": "zh-cn"
    }));
    assert_eq!(st2["ok"], true);
    assert_eq!(st2["port"].as_u64().unwrap() as u16, port1);
    assert_eq!(st2["url"].as_str().unwrap(), url1);

    // Bookmarked path opens directly with 200 OK and includes localStorage bookmark persistence
    {
        let mut s = TcpStream::connect(("127.0.0.1", port1)).unwrap();
        let req = format!("GET {path1} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        s.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.contains("kb_lan_bookmark_path"));
        assert!(!resp.contains("320);"));
    }

    // Session 3: rotateToken=true keeps the same fixed port while invalidating the old token (404 + "/" bounce)
    let st3 = daemon.handle_ipc_request(&json!({
        "action": "lan_input_start",
        "bindLocalOnly": true,
        "persistBookmark": true,
        "rotateToken": true,
        "ttlSeconds": 120,
        "locale": "zh-cn"
    }));
    assert_eq!(st3["port"].as_u64().unwrap() as u16, port1);
    assert_ne!(st3["url"].as_str().unwrap(), url1);
    {
        let mut s = TcpStream::connect(("127.0.0.1", port1)).unwrap();
        let req = format!("GET {path1} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        s.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 404 Not Found"));
        assert!(resp.contains(r#"location.replace("/")"#));
    }

    let _ = daemon.handle_ipc_request(&json!({"action": "lan_input_stop"}));
    let _ = std::fs::remove_dir_all(&tmp);
}


#[test]
fn shuangpin_codec_and_ptrie_mode_switch() {
    use crate::shuangpin::{
        CANON_MANDARIN_SYLLABLES, ShuangpinScheme, encode_skeleton_for_rime_schema,
        resolve_swipe_shuangpin_mode, syllable_to_shuangpin,
    };
    use std::ffi::{CStr, CString, c_char, c_float, c_int, c_void};

    unsafe extern "C" {
        fn kb_swipe_ctc_ptrie_create(
            dict_files_newline_sep: *const c_char,
            cache_bin_path: *const c_char,
            cache_sig: *const c_char,
        ) -> *mut c_void;
        fn kb_swipe_ctc_ptrie_destroy(ptr: *mut c_void);
        fn kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr: *mut c_void, mode: c_int);
        fn kb_swipe_ctc_decode_ptrie(
            ptrie_ptr: *const c_void,
            log_probs_27: *const c_float,
            t: c_int,
            beam_width: c_int,
            max_syllables: c_int,
            acoustic_scale: c_float,
            prior_scale: c_float,
            top_k: c_int,
            out_texts_buf: *mut c_char,
            out_costs_3: *mut c_float,
        ) -> c_int;
    }

    // 1. Every canonical 413 Mandarin syllable encodes cleanly across all 4 mainstream schemes
    for &scheme in &[
        ShuangpinScheme::Flypy,
        ShuangpinScheme::Zrm,
        ShuangpinScheme::Ms,
        ShuangpinScheme::Sogou,
    ] {
        for &syl in CANON_MANDARIN_SYLLABLES {
            let std_c = syllable_to_shuangpin(syl, scheme, false)
                .unwrap_or_else(|| panic!("missing std shuangpin for {syl} in {scheme:?}"));
            let cmp_c = syllable_to_shuangpin(syl, scheme, true)
                .unwrap_or_else(|| panic!("missing 26key shuangpin for {syl} in {scheme:?}"));
            assert!(std_c[0].is_ascii_lowercase());
            assert!(std_c[1].is_ascii_lowercase() || std_c[1] == b';');
            assert!(cmp_c[0].is_ascii_lowercase() && cmp_c[1].is_ascii_lowercase());
        }
    }

    assert_eq!(encode_skeleton_for_rime_schema("shuang'pin", "double_pinyin_flypy"), "ul'pb");
    assert_eq!(encode_skeleton_for_rime_schema("shuang'pin", "double_pinyin"), "ud'pn");
    assert_eq!(encode_skeleton_for_rime_schema("bei'jing", "double_pinyin_mspy"), "bz'j;");
    assert_eq!(encode_skeleton_for_rime_schema("ang'er", "double_pinyin_sogou"), "oh'or");
    assert_eq!(encode_skeleton_for_rime_schema("shuang'pin", "rime_ice"), "shuang'pin");

    let st_sp = serde_json::from_value::<serde_json::Map<String, Value>>(json!({
        "enabled": true,
        "shuangpin": {"enabled": true, "scheme": "flypy"}
    })).unwrap();
    assert_eq!(resolve_swipe_shuangpin_mode(&st_sp), 0);

    // 2. Live PTrie dynamic Shuangpin L-Trie hot-swap without rebuilding P-Trie
    let tmp = std::env::temp_dir().join(format!("kb-sp-ptrie-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let dict_p = tmp.join("mini.dict.yaml");
    std::fs::write(
        &dict_p,
        "---\nname: mini\nversion: 1\n...\n双拼\tshuang pin\t5000\n攻略\tgong lve\t4200\n宁静\tning jing\t4100\n",
    ).unwrap();
    let c_dict = CString::new(dict_p.to_string_lossy().as_bytes()).unwrap();
    let c_empty = CString::new("").unwrap();
    let ptr = unsafe { kb_swipe_ctc_ptrie_create(c_dict.as_ptr(), c_empty.as_ptr(), c_empty.as_ptr()) };
    assert!(!ptr.is_null());

    let make_lp_for_letters = |letters: &[u8]| -> Vec<f32> {
        // Interleave blank frames so repeated letters (e.g. j->y, y->y) decode cleanly in CTC
        let mut lp = Vec::with_capacity(letters.len() * 2 * 27);
        for &ch in letters {
            let mut row = [-18.0f32; 27];
            row[(ch - b'a') as usize] = -0.02f32;
            row[26] = -4.5f32;
            lp.extend_from_slice(&row);
            let mut blk = [-18.0f32; 27];
            blk[26] = -0.02f32;
            lp.extend_from_slice(&blk);
        }
        lp
    };

    let decode_top1 = |lp: &[f32]| -> String {
        let mut out_txt = vec![0u8; 5 * 128];
        let mut out_cost = vec![0.0f32; 5 * 3];
        let t = (lp.len() / 27) as c_int;
        let n = unsafe {
            kb_swipe_ctc_decode_ptrie(
                ptr,
                lp.as_ptr(),
                t,
                64,
                6,
                1.0,
                1.0,
                5,
                out_txt.as_mut_ptr() as *mut c_char,
                out_cost.as_mut_ptr(),
            )
        };
        assert!(n > 0, "expected >= 1 decoded candidate");
        unsafe { CStr::from_ptr(out_txt.as_ptr() as *const c_char) }
            .to_string_lossy()
            .into_owned()
    };

    // Switch to Flypy (mode = 1): u-l-p-b -> shuang'pin, g-s-l-t -> gong'lve (via l_alt_syl_id on lt: lue/lve!)
    unsafe { kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr, 1) };
    assert_eq!(decode_top1(&make_lp_for_letters(b"ulpb")), "shuang'pin");
    assert_eq!(decode_top1(&make_lp_for_letters(b"gslt")), "gong'lve");

    // Switch to MS Shuangpin (mode = 3): 26-key `Y -> ing` decodes n-y-j-y -> ning'jing (even though ny collides with nv!)
    unsafe { kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr, 3) };
    assert_eq!(decode_top1(&make_lp_for_letters(b"nyjy")), "ning'jing");

    // Switch back to Full Pinyin (mode = 0) instantaneously on the same PTrie
    unsafe { kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr, 0) };
    assert_eq!(decode_top1(&make_lp_for_letters(b"shuangpin")), "shuang'pin");

    unsafe { kb_swipe_ctc_ptrie_destroy(ptr) };
    let _ = std::fs::remove_dir_all(&tmp);
}


#[test]
fn test_offline_voice_simd_and_worker_pool_parity() {
    use crate::offline_voice::simd::{
        axpy_f32, enter_worker_pool, exact_gelu, gelu_inplace, layer_norm_inplace,
        layer_norm_row_scalar, qgemm_per_row, quantize_one_row, quantize_one_row_scalar,
        quantize_rows, softmax_norm_f32,
    };

    // 1. AVX2 vs scalar row quantization across odd & BERT dimensions
    for len in [1usize, 15, 31, 32, 33, 127, 768, 1031, 3072] {
        let src: Vec<f32> = (0..len)
            .map(|i| (((i as f32) * 1.73205 - (len as f32) * 0.61) * 0.037).sin() * 14.3)
            .collect();
        let mut q_simd = vec![0i8; len];
        let mut q_ref = vec![0i8; len];
        let mut s_simd = 0.0f32;
        let mut s_ref = 0.0f32;
        quantize_one_row(&src, &mut q_simd, &mut s_simd);
        quantize_one_row_scalar(&src, &mut q_ref, &mut s_ref);
        assert!((s_simd - s_ref).abs() <= 1e-6, "scale mismatch len={len}: {s_simd} vs {s_ref}");
        assert_eq!(q_simd, q_ref, "AVX2 quantize must be bit-identical to scalar round() at len={len}");
    }

    // 2. Scoped 4-worker pool + re-entrant guard: GELU, LayerNorm, and 2D-tiled INT8 QGEMM parity
    let n_vals = 20_000usize;
    let mut gelu_buf: Vec<f32> = (0..n_vals)
        .map(|i| -15.0 + 30.0 * (i as f32) / (n_vals as f32))
        .collect();
    let gelu_ref: Vec<f32> = gelu_buf.iter().map(|&v| exact_gelu(v)).collect();

    let rows = 67usize;
    let cols = 768usize;
    let out_n = 196usize;
    let mut ln_simd: Vec<f32> = (0..rows * cols)
        .map(|i| (((i * 131 + 17) % 1009) as f32 - 504.0) * 0.013)
        .collect();
    let mut ln_ref = ln_simd.clone();
    let gamma: Vec<f32> = (0..cols).map(|i| 0.75 + (i as f32) * 0.0005).collect();
    let beta: Vec<f32> = (0..cols).map(|i| -0.2 + (i as f32) * 0.0004).collect();
    for r in 0..rows {
        layer_norm_row_scalar(&mut ln_ref[r * cols..(r + 1) * cols], &gamma, &beta);
    }

    // Reference single-threaded QGEMM (before entering pool)
    let act_st = quantize_rows(&ln_ref, cols);
    let weights: Vec<i8> = (0..out_n * cols)
        .map(|i| (((i * 73 + 29) % 251) as i32 - 125) as i8)
        .collect();
    let w_scales: Vec<f32> = (0..out_n).map(|i| 0.004 + (i as f32) * 0.00003).collect();
    let bias: Vec<f32> = (0..out_n).map(|i| (i as f32) * 0.01 - 0.5).collect();
    let gemm_st = qgemm_per_row(&act_st, &weights, out_n, &w_scales, Some(&bias));

    {
        let _outer_pool = enter_worker_pool(4);
        let _inner_noop = enter_worker_pool(4);
        gelu_inplace(&mut gelu_buf);
        layer_norm_inplace(&mut ln_simd, cols, &gamma, &beta);
        let act_mt = quantize_rows(&ln_ref, cols);
        assert_eq!(act_mt.data, act_st.data);
        assert_eq!(act_mt.row_scales, act_st.row_scales);
        let gemm_mt = qgemm_per_row(&act_mt, &weights, out_n, &w_scales, Some(&bias));
        assert_eq!(gemm_mt, gemm_st, "multi-core 2D-tiled QGEMM must match single-thread bit-for-bit");
    }

    let max_gelu_err = gelu_buf
        .iter()
        .zip(gelu_ref.iter())
        .fold(0.0f32, |m, (&a, &b)| m.max((a - b).abs()));
    assert!(max_gelu_err < 5e-6, "max_gelu_err={max_gelu_err}");

    let max_ln_err = ln_simd
        .iter()
        .zip(ln_ref.iter())
        .fold(0.0f32, |m, (&a, &b)| m.max((a - b).abs()));
    assert!(max_ln_err < 1e-5, "max_ln_err={max_ln_err}");

    // 3. AVX2 softmax_norm_f32 & axpy_f32 parity across odd & 64-dim head lengths
    for slen in [1usize, 7, 8, 15, 24, 33, 64, 67] {
        let mut sc_simd: Vec<f32> = (0..slen).map(|i| ((i as f32) * 0.43 - 3.2).sin() * 6.5).collect();
        let max_s = sc_simd.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let mut sc_ref = sc_simd.clone();
        let mut s_ref = 0.0f32;
        for v in &mut sc_ref {
            *v = (*v - max_s).exp();
            s_ref += *v;
        }
        for v in &mut sc_ref {
            *v /= s_ref;
        }
        softmax_norm_f32(&mut sc_simd, max_s);
        for (a, b) in sc_simd.iter().zip(sc_ref.iter()) {
            assert!((a - b).abs() < 1e-6, "softmax mismatch len={slen}: {a} vs {b}");
        }

        let mut dst_simd: Vec<f32> = (0..slen).map(|i| (i as f32) * 0.125 - 1.0).collect();
        let mut dst_ref = dst_simd.clone();
        axpy_f32(&mut dst_simd, 0.375, &sc_ref);
        for (d, &s) in dst_ref.iter_mut().zip(sc_ref.iter()) {
            *d += 0.375 * s;
        }
        for (a, b) in dst_simd.iter().zip(dst_ref.iter()) {
            assert!((a - b).abs() < 1e-6, "axpy mismatch len={slen}: {a} vs {b}");
        }
    }
}


#[test]
fn test_dynamic_lexicon_overlay_stage3_and_online_hotword_prompt() {
    use crate::offline_voice::en_spell::restore_paraformer_english_with_data_dir;
    use crate::paths::{KBPaths, atomic_write_bytes};
    use crate::voice::{ResolvedVoiceConfig, encode_wav_s16le_mono, transcribe_wav_http};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let tmp_dir = std::env::temp_dir().join(format!(
        "kb-lex-overlay-test-{}",
        unsafe { libc::getpid() }
    ));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(tmp_dir.join("rime-user")).unwrap();
    std::fs::create_dir_all(tmp_dir.join("repos/steam-local-library")).unwrap();
    std::fs::create_dir_all(tmp_dir.join("repos/deck-tech-gaming")).unwrap();
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, tmp_dir.join("_home"), tmp_dir.clone());

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock asr");
    let port = listener.local_addr().unwrap().port();

    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_string(&serde_json::json!({
            "enabledAddons": ["steam-local-library", "deck-tech-gaming"],
            "voice": {
                "enabled": true,
                "mode": "online",
                "provider": "openai_compat",
                "baseUrl": format!("http://127.0.0.1:{port}/v1"),
                "model": "gpt-4o-mini-transcribe"
            }
        }))
        .unwrap()
        .as_bytes(),
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &paths.voice_secret_file(),
        br#"{"apiKey":"test-hotword-key"}"#,
        0o600,
    )
    .unwrap();
    atomic_write_bytes(
        &paths.custom_phrase_file(),
        "赛博小鹤\tsai bo xiao he\t200000\nOptiDeck\toptideck\t100000\n".as_bytes(),
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &tmp_dir.join("repos/steam-local-library/steam_local_library.dict.yaml"),
        "---\nname: steam_local_library\nversion: \"1.0\"\n...\n霍格沃茨之遗\thuo ge wo ci zhi yi\t800\n双人成行\tshuang ren cheng xing\t800\n".as_bytes(),
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &tmp_dir.join("repos/steam-local-library/en_terms.tsv"),
        b"# key\tcanonical\nspellrogue\tSpellRogue\nparagnosia\tParagnosia\n",
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &tmp_dir.join("repos/deck-tech-gaming/deck_tech_gaming.dict.yaml"),
        "---\nname: deck_tech_gaming\nversion: \"1.0\"\n...\n帧生成\tzhen sheng cheng\t350\n小丑牌\txiao chou pai\t360\n".as_bytes(),
        0o644,
    )
    .unwrap();

    // 1. Stage 3 restores built-in Steam Deck terms + dynamic Steam game proper nouns + custom_phrase ASCII
    let fixed = restore_paraformer_english_with_data_dir(
        "在 s t e a m d e c k 开启 f s r 三 玩 s p e l l r o g u e 和 o p t i d e c k",
        Some(&tmp_dir),
    );
    assert_eq!(fixed, "在Steam Deck开启FSR3玩SpellRogue和OptiDeck");

    // 2. Online HTTP ASR builds hotword_prompt from custom_phrase + enabled addons and sends multipart `prompt`
    let cfg = ResolvedVoiceConfig::load(&paths, None);
    assert!(cfg.hotword_prompt.contains("赛博小鹤"), "prompt={}", cfg.hotword_prompt);
    assert!(cfg.hotword_prompt.contains("霍格沃茨之遗"), "prompt={}", cfg.hotword_prompt);
    assert!(cfg.hotword_prompt.contains("帧生成"), "prompt={}", cfg.hotword_prompt);

    let server_handle = std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().expect("accept curl");
        sock.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match sock.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    let s = String::from_utf8_lossy(&buf);
                    if s.contains("RIFF") && s.ends_with("--\r\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let req_str = String::from_utf8_lossy(&buf).to_string();
        assert!(req_str.contains("name=\"prompt\""), "missing prompt field: {req_str}");
        assert!(req_str.contains("赛博小鹤"), "missing custom phrase in prompt: {req_str}");
        assert!(req_str.contains("霍格沃茨之遗"), "missing steam title in prompt: {req_str}");
        let body = r#"{"text":"霍格沃茨之遗帧生成"}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = sock.write_all(resp.as_bytes());
    });

    let wav = encode_wav_s16le_mono(&[120i16; 320], 16_000);
    let out = transcribe_wav_http(&cfg, &tmp_dir, 99, &wav).expect("mock online transcribe");
    assert_eq!(out, "霍格沃茨之遗帧生成");
    server_handle.join().unwrap();

    let _ = std::fs::remove_dir_all(&tmp_dir);
}


#[test]
fn test_swipe_decode_only_epoch_fence_and_safe_token_rollback() {
    let td = make_temp_dir("swipe-fence-rollback");
    let paths = KBPaths::resolve(Some(&td));
    let lexicon_dir = paths.bundles_dir().join("swipe-en-lexicon");
    fs::create_dir_all(&lexicon_dir).unwrap();
    atomic_write_bytes(
        &lexicon_dir.join("en.json"),
        serde_json::to_vec(&json!({
            "version": "en-v1",
            "entries": [["test", 250000], ["text", 210000], ["tent", 80000], ["name", 240000]]
        }))
        .unwrap()
        .as_slice(),
        0o644,
    )
    .unwrap();
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec(&json!({
            "enabled": true,
            "enabledBundles": ["swipe-en-lexicon"],
            "swipe": {
                "enabled": true,
                "enLexiconInstalled": true,
                "enLexiconEnabled": true,
                "bilingualPinyin": true
            }
        }))
        .unwrap()
        .as_slice(),
        0o600,
    )
    .unwrap();

    let mut daemon = CoreDaemon::new(paths.clone(), false);
    assert!(daemon.swipe.sync_english_bundle(&paths));
    assert!(daemon.swipe.sync_mandarin(&paths));
    let en_id = daemon.attach_mock_english_engine_for_test();

    // Seed an active pending composition ("prior") before decoding a new swipe
    daemon.set_mock_english_pending_for_test(en_id, &["prior".to_string()], None);
    assert_eq!(daemon.mock_english_pending_word(en_id), "prior");
    let _ = daemon.take_recorded_ui_actions_for_test();

    let keys = make_qwerty_keys(1.0, 0.0, 0.0);
    let kc = |ch: char| -> (f64, f64) {
        let k = keys.iter().find(|v| v["key"] == ch.to_string()).unwrap();
        (
            k["x"].as_f64().unwrap() + 0.5 * k["width"].as_f64().unwrap(),
            k["y"].as_f64().unwrap() + 0.5 * k["height"].as_f64().unwrap(),
        )
    };
    let (tx, ty) = kc('t');
    let (ex, ey) = kc('e');
    let (sx, sy) = kc('s');
    let (nx, ny) = kc('n');
    let (ax, ay) = kc('a');
    let (mx, my) = kc('m');

    // 1. Phase "decode_only" decodes "test" WITHOUT mutating or auto-committing the active "prior" composition!
    let dec_only = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "req-a-1",
            "bindingId": "kb-A",
            "epoch": 1,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": tx, "y": ty, "t": 0, "seg": 0},
                    {"x": ex, "y": ey, "t": 60, "seg": 0},
                    {"x": sx, "y": sy, "t": 120, "seg": 0},
                    {"x": tx, "y": ty, "t": 180, "seg": 0}
                ]
            }
        }
    }));
    assert_eq!(dec_only["ok"], true);
    assert_eq!(dec_only["applied"], false);
    assert_eq!(dec_only["committed"], false);
    assert_eq!(dec_only["staged"], false);
    assert_eq!(dec_only["word"], "test");
    assert_eq!(dec_only["hadPriorComposition"], true);
    let prior_cseq = dec_only["compositionSeq"].as_u64().unwrap();
    assert_eq!(dec_only["engineId"], en_id);
    assert_eq!(
        daemon.mock_english_pending_word(en_id),
        "prior",
        "decode_only must NEVER touch or flush active engine composition!"
    );
    assert!(
        daemon.take_recorded_ui_actions_for_test().is_empty(),
        "decode_only must emit ZERO UiActions!"
    );

    // 1b. [P0-1] If apply arrives while allowPriorCommit=false (e.g., ?123 interrupted before commit allowed),
    //     it MUST reject without irreversibly CommitText'ing "prior"!
    let blocked_prior_apply = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "req-a-1",
            "bindingId": "kb-A",
            "epoch": 1,
            "allowPriorCommit": false,
            "expectedEngineId": en_id,
            "expectedCompositionSeq": prior_cseq,
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    assert_eq!(blocked_prior_apply["ok"], false);
    assert_eq!(blocked_prior_apply["requiresPriorCommit"], true);
    assert_eq!(daemon.mock_english_pending_word(en_id), "prior");
    assert!(
        !daemon
            .take_recorded_ui_actions_for_test()
            .iter()
            .any(|(_, a)| matches!(a, UiAction::CommitText(_))),
        "allowPriorCommit=false must NEVER emit UiAction::CommitText!"
    );

    // 2. Per-binding epoch fence: fencing kb-A to minEpoch=2 rejects stale epoch=1 apply on kb-A,
    //    while kb-B epoch=1 remains completely unaffected!
    let fence_res = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": {
            "phase": "fence",
            "bindingId": "kb-A",
            "minEpoch": 2,
            "points": { "touch": [], "left": [], "right": [] }
        }
    }));
    assert_eq!(fence_res["ok"], true);
    assert_eq!(fence_res["fenced"], true);

    let stale_apply = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "req-a-1",
            "bindingId": "kb-A",
            "epoch": 1,
            "allowPriorCommit": true,
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    assert_eq!(stale_apply["ok"], false);
    assert_eq!(stale_apply["stale"], true);
    assert_eq!(daemon.mock_english_pending_word(en_id), "prior");

    // 3. [P0-2] Same-binding concurrent decode_only A (requestId="r1" -> "test") and B (requestId="r2" -> "name")
    //    at the SAME (bindingId="kb-B", epoch=1) MUST NOT overwrite each other in cache!
    daemon.set_mock_english_pending_for_test(en_id, &[], None);
    let _ = daemon.take_recorded_ui_actions_for_test();
    let dec_b1 = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "r1",
            "bindingId": "kb-B",
            "epoch": 1,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": tx, "y": ty, "t": 0, "seg": 0},
                    {"x": ex, "y": ey, "t": 60, "seg": 0},
                    {"x": sx, "y": sy, "t": 120, "seg": 0},
                    {"x": tx, "y": ty, "t": 180, "seg": 0}
                ]
            }
        }
    }));
    let dec_b2 = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "r2",
            "bindingId": "kb-B",
            "epoch": 1,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": nx, "y": ny, "t": 0, "seg": 0},
                    {"x": ax, "y": ay, "t": 60, "seg": 0},
                    {"x": mx, "y": my, "t": 120, "seg": 0},
                    {"x": ex, "y": ey, "t": 180, "seg": 0}
                ]
            }
        }
    }));
    assert_eq!(dec_b1["word"], "test");
    assert_eq!(dec_b2["word"], "name");
    let seq_b1 = dec_b1["compositionSeq"].as_u64().unwrap();

    // Apply r1 -> MUST stage "test" (not "name"!)
    let apply_b1 = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "r1",
            "bindingId": "kb-B",
            "epoch": 1,
            "allowPriorCommit": true,
            "expectedEngineId": en_id,
            "expectedCompositionSeq": seq_b1,
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    assert_eq!(apply_b1["ok"], true);
    assert_eq!(apply_b1["committed"], true);
    assert_eq!(apply_b1["staged"], true);
    assert_eq!(apply_b1["applied"], true);
    assert_eq!(apply_b1["word"], "test");
    let tok_b = apply_b1["swipeToken"].as_u64().expect("must return owned swipeToken");
    assert!(tok_b > 0);
    assert_eq!(daemon.mock_english_pending_word(en_id), "test");

    // [P1-1] Duplicate apply with same requestId="r1" returns idempotent cached reply without double-committing!
    let _ = daemon.take_recorded_ui_actions_for_test();
    let replay_b1 = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "r1",
            "bindingId": "kb-B",
            "epoch": 1,
            "allowPriorCommit": true,
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    assert_eq!(replay_b1["ok"], true);
    assert_eq!(replay_b1["swipeToken"], tok_b);
    assert!(
        daemon.take_recorded_ui_actions_for_test().is_empty(),
        "idempotent requestId replay must emit ZERO duplicate UiActions!"
    );

    // 4. Real key event path (`on_process_key_event`) MUST supersede `active_swipe_token` and bump `composition_seq`!
    //    Pressing 'a' on English engine commits "test" + lets 'a' pass through, clearing `active_swipe_token`.
    let _ = daemon.simulate_english_key_for_test(en_id, b'a' as u32, 30, 0);
    daemon.set_mock_english_pending_for_test(en_id, &["newly_typed".to_string()], None);
    let rb_superseded = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": {
            "phase": "rollback_swipe",
            "bindingId": "kb-B",
            "swipeToken": tok_b
        }
    }));
    assert_eq!(rb_superseded["ok"], true);
    assert_eq!(rb_superseded["rolledBack"], false);
    assert_eq!(rb_superseded["superseded"], true);
    assert_eq!(
        daemon.mock_english_pending_word(en_id),
        "newly_typed",
        "late rollback_swipe after real key press must NEVER wipe newer user input!"
    );

    // Also verify Backspace via real `on_process_key_event` cancels active_swipe_token on a fresh swipe!
    daemon.set_mock_english_pending_for_test(en_id, &[], None);
    let dec_bs = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "r-bs",
            "bindingId": "kb-B",
            "epoch": 2,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": tx, "y": ty, "t": 0, "seg": 0},
                    {"x": ex, "y": ey, "t": 60, "seg": 0},
                    {"x": sx, "y": sy, "t": 120, "seg": 0},
                    {"x": tx, "y": ty, "t": 180, "seg": 0}
                ]
            }
        }
    }));
    let app_bs = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "r-bs",
            "bindingId": "kb-B",
            "epoch": 2,
            "allowPriorCommit": true,
            "expectedEngineId": dec_bs["engineId"],
            "expectedCompositionSeq": dec_bs["compositionSeq"],
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    let tok_bs = app_bs["swipeToken"].as_u64().unwrap();
    assert!(daemon.simulate_english_key_for_test(en_id, KEY_BACKSPACE, 14, 0));
    assert_eq!(daemon.mock_english_pending_word(en_id), "");
    let rb_after_bs = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": { "phase": "rollback_swipe", "bindingId": "kb-B", "swipeToken": tok_bs }
    }));
    assert_eq!(rb_after_bs["rolledBack"], false);
    assert_eq!(rb_after_bs["superseded"], true);

    // When active_swipe_token is still owned (untouched by any key press), rollback_swipe cleanly rolls back!
    let dec_rb = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "r-rb-ok",
            "bindingId": "kb-B",
            "epoch": 3,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": tx, "y": ty, "t": 0, "seg": 0},
                    {"x": ex, "y": ey, "t": 60, "seg": 0},
                    {"x": sx, "y": sy, "t": 120, "seg": 0},
                    {"x": tx, "y": ty, "t": 180, "seg": 0}
                ]
            }
        }
    }));
    let app_rb = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "r-rb-ok",
            "bindingId": "kb-B",
            "epoch": 3,
            "allowPriorCommit": true,
            "expectedEngineId": dec_rb["engineId"],
            "expectedCompositionSeq": dec_rb["compositionSeq"],
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    let tok_rb = app_rb["swipeToken"].as_u64().unwrap();
    assert_eq!(daemon.mock_english_pending_word(en_id), "test");
    let rb_owned = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": {
            "phase": "rollback_swipe",
            "bindingId": "kb-B",
            "swipeToken": tok_rb
        }
    }));
    assert_eq!(rb_owned["ok"], true);
    assert_eq!(rb_owned["rolledBack"], true);
    assert_eq!(daemon.mock_english_pending_word(en_id), "");

    // 5. [P0-2] Bounded FIFO fence map (>128 bindings): evicts oldest FIFO entries WITHOUT wiping recent active bindings!
    let _ = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": { "phase": "fence", "bindingId": "kb-evict-0", "minEpoch": 5, "points": {} }
    }));
    for idx_f in 1..=120 {
        let _ = daemon.handle_ipc_request(&json!({
            "action": "decode_swipe",
            "language": "en",
            "trace": { "phase": "fence", "bindingId": format!("kb-fill-{idx_f}"), "minEpoch": 4, "points": {} }
        }));
    }
    let _ = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "trace": { "phase": "fence", "bindingId": "kb-keep-recent", "minEpoch": 7, "points": {} }
    }));
    for idx_f in 121..=140 {
        let _ = daemon.handle_ipc_request(&json!({
            "action": "decode_swipe",
            "language": "en",
            "trace": { "phase": "fence", "bindingId": format!("kb-fill-{idx_f}"), "minEpoch": 4, "points": {} }
        }));
    }
    // kb-keep-recent MUST still enforce minEpoch=7 even after >128 total bindings were registered!
    let check_recent_fence = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "en",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "r-fenced",
            "bindingId": "kb-keep-recent",
            "epoch": 6,
            "mode": "touch",
            "points": { "touch": [{"x": tx, "y": ty, "t": 0, "seg": 0}] }
        }
    }));
    assert_eq!(check_recent_fence["ok"], false);
    assert_eq!(check_recent_fence["stale"], true);

    // 6. [P0-1 & P0-3] Pinyin prior composition protection + server-issued (engineId, compositionSeq) clear_composition
    //    + dual-engine isolation (clearing Pinyin NEVER wipes English pending word, and vice versa)!
    daemon.set_mock_english_pending_for_test(en_id, &["keep_en".to_string()], None);
    let py_id = daemon.attach_mock_pinyin_engine_for_test();
    daemon.set_mock_pinyin_standalone_for_test(py_id, vec!["你好".to_string()], None);
    let _ = daemon.take_recorded_ui_actions_for_test();

    // Pinyin decode_only with active "你好" composition -> zero CommitText, hadPriorComposition=true
    let py_dec = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "pinyin",
        "keys": keys,
        "trace": {
            "phase": "decode_only",
            "requestId": "py-r1",
            "bindingId": "kb-py",
            "epoch": 1,
            "mode": "touch",
            "points": {
                "touch": [
                    {"x": tx, "y": ty, "t": 0, "seg": 0},
                    {"x": 0.5 * (tx + ex), "y": 0.5 * (ty + ey), "t": 35, "seg": 0},
                    {"x": ex, "y": ey, "t": 70, "seg": 0},
                    {"x": 0.5 * (ex + sx), "y": 0.5 * (ey + sy), "t": 110, "seg": 0},
                    {"x": sx, "y": sy, "t": 150, "seg": 0},
                    {"x": 0.5 * (sx + tx), "y": 0.5 * (sy + ty), "t": 190, "seg": 0},
                    {"x": tx, "y": ty, "t": 230, "seg": 0}
                ]
            }
        }
    }));
    assert_eq!(py_dec["ok"], true);
    assert_eq!(py_dec["hadPriorComposition"], true);
    assert_eq!(daemon.mock_pinyin_standalone_candidates(py_id), vec!["你好".to_string()]);
    assert!(daemon.take_recorded_ui_actions_for_test().is_empty());

    // Pinyin apply with allowPriorCommit=false -> rejected with ZERO CommitText!
    let py_blocked = daemon.handle_ipc_request(&json!({
        "action": "decode_swipe",
        "language": "pinyin",
        "keys": keys,
        "trace": {
            "phase": "apply",
            "requestId": "py-r1",
            "bindingId": "kb-py",
            "epoch": 1,
            "allowPriorCommit": false,
            "expectedEngineId": py_dec["engineId"],
            "expectedCompositionSeq": py_dec["compositionSeq"],
            "mode": "touch",
            "points": { "touch": [] }
        }
    }));
    assert_eq!(py_blocked["ok"], false);
    assert_eq!(py_blocked["requiresPriorCommit"], true);
    assert_eq!(daemon.mock_pinyin_standalone_candidates(py_id), vec!["你好".to_string()]);
    assert!(
        !daemon
            .take_recorded_ui_actions_for_test()
            .iter()
            .any(|(_, a)| matches!(a, UiAction::CommitText(_))),
        "Pinyin apply with allowPriorCommit=false must emit ZERO CommitText!"
    );

    // Snapshot active Pinyin composition -> returns (engineId, compositionSeq)
    let snap_old = daemon.handle_ipc_request(&json!({
        "action": "clear_composition",
        "snapshot_only": true
    }));
    assert_eq!(snap_old["ok"], true);
    assert_eq!(snap_old["engineId"], py_id);
    assert_eq!(snap_old["hasComposition"], true);
    let old_seq = snap_old["compositionSeq"].as_u64().unwrap();

    // User finishes old session and starts a NEW session with the EXACT SAME text ("你好")!
    // Old text-only expected_token would collide and falsely wipe the new session,
    // whereas (expected_engine_id, expected_composition_seq) detects the bumped composition_seq!
    let _ = daemon.simulate_pinyin_key_for_test(py_id, KEY_SPACE, 57, 0);
    daemon.set_mock_pinyin_standalone_for_test(py_id, vec!["你好".to_string()], None);
    let new_seq = daemon.mock_engine_composition_seq_for_test(py_id);
    assert_ne!(new_seq, old_seq, "new session with same text must have bumped compositionSeq");

    let skipped_same_text = daemon.handle_ipc_request(&json!({
        "action": "clear_composition",
        "expected_engine_id": py_id,
        "expected_composition_seq": old_seq
    }));
    assert_eq!(skipped_same_text["ok"], true);
    assert_eq!(skipped_same_text["skippedSuperseded"], true);
    assert_eq!(
        daemon.mock_pinyin_standalone_candidates(py_id),
        vec!["你好".to_string()],
        "same-text new composition session MUST NOT be wiped by stale compositionSeq!"
    );

    // Matching (expected_engine_id, expected_composition_seq) clears ONLY Pinyin engine py_id,
    // leaving coexisting English engine en_id ("keep_en") 100% untouched!
    let matched_clear = daemon.handle_ipc_request(&json!({
        "action": "clear_composition",
        "expected_engine_id": py_id,
        "expected_composition_seq": new_seq
    }));
    assert_eq!(matched_clear["ok"], true);
    assert_eq!(matched_clear["clearedEngineId"], py_id);
    assert!(daemon.mock_pinyin_standalone_candidates(py_id).is_empty());
    assert_eq!(
        daemon.mock_english_pending_word(en_id),
        "keep_en",
        "clearing focused Pinyin engine must NEVER wipe coexisting English engine!"
    );

    let _ = fs::remove_dir_all(&td);
}

// ============================================================================
// Worker A Public Distribution Hardening Regression Suite:
// 1. `--voice-worker` subprocess fault isolation, SIGKILL survival, recovery,
//    2-consecutive-crash-in-60s circuit breaker, 1.5s cancel grace SIGKILL reap,
//    30s idle auto-exit, and `.lease` flock(LOCK_SH) lifecycle.
// 2. `para_shim.c` process-level ORT singleton (single dlopen) & 6-step munmap.
// 3. Six-tuple focus commit gate (FocusOut, engine switch, PASSWORD/PIN, Reset,
//    OSK collapse, cancel-1-start-2 late-1 arrival) & legacy devRecording reset.
// 4. Stage 2 FireRedVAD silence-valley zero-overlap chunking (18s+1 .. 60s).
// 5. `< 160ms` short press zero ORT prewarm + `BertScratch` bit/token equivalence (<= 20 MiB).
// ============================================================================

static TEST_SUBPROCESS_PORT_GUARD: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[test]
fn __kb_voice_worker_entry_shim() {
    let explicit_worker_invocation = std::env::args()
        .any(|a| a == "native_tests::__kb_voice_worker_entry_shim")
        || std::env::var("KB_VOICE_WORKER_FD")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
    if explicit_worker_invocation
        && let Some(fd) = crate::voice::find_inherited_seqpacket_fd()
    {
        let code = crate::voice::run_voice_worker_from_env_or_fd(Some(fd));
        std::process::exit(code);
    }
}

fn locate_staged_offline_v2_bundle_for_test() -> Option<std::path::PathBuf> {
    for cand in [
        "/var/tmp/kb-voice-offline-v2-stage",
        "/tmp/kb-voice-offline-v2-stage",
        "/tmp/kb-voice-offline-bundle",
    ] {
        let p = std::path::Path::new(cand);
        if p.join("libonnxruntime.so").is_file()
            && p.join("bert_mlm.aicb").is_file()
            && p.join("firered_punc.aicb").is_file()
            && p.join("lexicon.aicl").is_file()
            && p.join("firered_stream_vad.aicv").is_file()
        {
            return Some(p.to_path_buf());
        }
    }
    None
}

fn make_isolated_test_root_matching_fs(anchor: Option<&std::path::Path>, tag: &str) -> std::path::PathBuf {
    let base = if anchor.is_some_and(|p| p.starts_with("/var/tmp")) && std::path::Path::new("/var/tmp").is_dir() {
        std::path::PathBuf::from("/var/tmp")
    } else {
        std::env::temp_dir()
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = base.join(format!("kb-{tag}-{}-{nanos}", unsafe { libc::getpid() }));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn populate_mock_or_real_offline_bundle(
    paths: &KBPaths,
    staged_real: Option<&std::path::Path>,
) -> bool {
    let dst = paths.bundles_dir().join("voice-zh-offline");
    std::fs::create_dir_all(dst.join("paraformer")).unwrap();
    if let Some(staged) = staged_real {
        for rel in [
            "libonnxruntime.so",
            "firered_stream_vad.aicv",
            "lexicon.aicl",
            "bert_mlm.aicb",
            "firered_punc.aicb",
            "paraformer/model.int8.ort",
            "paraformer/model.int8.onnx",
            "paraformer/tokens.txt",
        ] {
            let s = staged.join(rel);
            if !s.is_file() {
                continue;
            }
            let d = dst.join(rel);
            if std::fs::hard_link(&s, &d).is_err() {
                std::fs::copy(&s, &d).unwrap();
            }
        }
        true
    } else {
        for rel in [
            "libonnxruntime.so",
            "firered_stream_vad.aicv",
            "lexicon.aicl",
            "bert_mlm.aicb",
            "firered_punc.aicb",
            "paraformer/model.int8.ort",
            "paraformer/tokens.txt",
        ] {
            std::fs::write(dst.join(rel), b"mock-offline-asset").unwrap();
        }
        false
    }
}

#[test]
fn test_voice_worker_isolation_sigkill_recovery_circuit_breaker_and_lease_lock() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::offline_voice::BundleLeaseGuard;
    use crate::server::CoreDaemon;
    use crate::voice::{
        VOICE_CIRCUIT_OPEN_CODE, VOICE_WORKER_CRASH_CODE, is_offline_voice_bundle_ready,
        offline_voice_bundle_dir,
    };
    use std::os::unix::io::AsRawFd;

    let staged = locate_staged_offline_v2_bundle_for_test();
    let root = make_isolated_test_root_matching_fs(staged.as_deref(), "voice-worker-iso");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    let has_real_bundle = populate_mock_or_real_offline_bundle(&paths, staged.as_deref());
    assert!(is_offline_voice_bundle_ready(&paths));

    // Configure local offline mode AND also write a dummy apiKey to prove local failures NEVER fall back to cloud ASR!
    std::fs::write(
        paths.voice_secret_file(),
        r#"{"apiKey":"sk-should-never-be-called-in-local-mode"}"#,
    )
    .unwrap();
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": {
                "enabled": true,
                "mode": "local",
                "baseUrl": "http://127.0.0.1:9/v1"
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let bdir = offline_voice_bundle_dir(&paths);

    // 1. Verify BundleLeaseGuard (.lease flock(LOCK_SH)) blocks LOCK_EX|LOCK_NB and refuses symlinks
    {
        let lease_guard = BundleLeaseGuard::acquire(&bdir).expect("acquire .lease LOCK_SH");
        let lease_path = bdir.join(".lease");
        assert!(lease_path.is_file());
        let probe_f = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&lease_path)
            .unwrap();
        let ex_rc = unsafe { libc::flock(probe_f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        assert_ne!(ex_rc, 0, "LOCK_EX|LOCK_NB must be blocked while BundleLeaseGuard holds LOCK_SH");

        drop(lease_guard);
        let ex_ok = unsafe { libc::flock(probe_f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        assert_eq!(ex_ok, 0, "LOCK_EX|LOCK_NB must succeed immediately after BundleLeaseGuard drops");
        unsafe {
            let _ = libc::flock(probe_f.as_raw_fd(), libc::LOCK_UN);
        }

        // Symlinked .lease must be rejected with ELOOP / non-symlink refusal
        std::fs::remove_file(&lease_path).unwrap();
        std::os::unix::fs::symlink("/dev/null", &lease_path).unwrap();
        assert!(
            BundleLeaseGuard::acquire(&bdir).is_err(),
            "symlinked .lease must be rejected by O_NOFOLLOW"
        );
        std::fs::remove_file(&lease_path).unwrap();
    }

    let mut daemon = CoreDaemon::new(paths.clone(), true);
    let _py_id = daemon.attach_mock_pinyin_engine_for_test();
    let en_id = daemon.attach_mock_english_engine_for_test();

    // 2. Spawn real `--voice-worker` subprocess holding `.lease` LOCK_SH, then send external `SIGKILL`!
    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("hang_on_cancel".to_string()));
    let synth_320ms = vec![1800i16; 5600]; // 350ms >= 160ms
    let start1 = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": synth_320ms,
    }));
    assert_eq!(start1["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(320));
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_stop"}));

    // Wait for `--voice-worker` subprocess to enter active stage & acquire `.lease` LOCK_SH
    let mut worker_pid: Option<u32> = None;
    let wait_t0 = std::time::Instant::now();
    while wait_t0.elapsed() < std::time::Duration::from_secs(4) {
        daemon.pump_voice_events();
        if let Some(pid) = daemon.voice.active_worker_pid() {
            let probe_lease = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .open(bdir.join(".lease"))
                .unwrap();
            let rc = unsafe { libc::flock(probe_lease.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
            if rc != 0 {
                worker_pid = Some(pid);
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let pid1 = worker_pid.expect("expected live --voice-worker holding .lease LOCK_SH");
    assert_ne!(pid1, unsafe { libc::getpid() } as u32, "--voice-worker must be an isolated child OS process");

    // External SIGKILL against `--voice-worker`!
    assert_eq!(unsafe { libc::kill(pid1 as i32, libc::SIGKILL) }, 0);

    // Wait for supervisor to detect EOF, reap child, and emit structured crash event
    let mut saw_crash1_err = false;
    let t_crash1 = std::time::Instant::now();
    while t_crash1.elapsed() < std::time::Duration::from_secs(3) {
        daemon.pump_voice_events();
        for ev in daemon.take_broadcast_events_for_test() {
            if ev["phase"] == "error" {
                assert_eq!(ev["errorCode"], VOICE_WORKER_CRASH_CODE);
                assert_eq!(ev["circuitBreakerOpen"], false);
                saw_crash1_err = true;
            }
        }
        if saw_crash1_err {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(saw_crash1_err, "expected structured VOICE_WORKER_CRASHED event after SIGKILL");

    // Kernel must have automatically released `.lease` LOCK_SH upon worker SIGKILL!
    {
        let probe_lease = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(bdir.join(".lease"))
            .unwrap();
        let rc = unsafe { libc::flock(probe_lease.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        assert_eq!(rc, 0, "kernel must release .lease LOCK_SH immediately when --voice-worker is SIGKILLed");
        unsafe {
            let _ = libc::flock(probe_lease.as_raw_fd(), libc::LOCK_UN);
        }
    }

    // Main `--ibus` daemon must remain 100% healthy for ping & regular keyboard input!
    let ping_after = daemon.handle_ipc_request(&serde_json::json!({"action": "ping"}));
    assert_eq!(ping_after["ok"], true);
    daemon.set_mock_english_pending_for_test(en_id, &["steam".to_string(), "deck".to_string()], None);
    assert!(daemon.simulate_english_key_for_test(en_id, crate::engine_state::KEY_SPACE, 65, 0));
    assert_eq!(daemon.mock_english_pending_word(en_id), "");
    let commit_after = daemon.handle_ipc_request(&serde_json::json!({"action": "commit_text", "text": "拼音存活"}));
    assert_eq!(commit_after["ok"], true);
    assert!(!daemon.voice.is_circuit_breaker_open(&paths), "1 crash must not open circuit breaker yet");

    // 3. Recovery after single crash (real 5-stage self-test when v2 bundle staged, or mock_ok worker run in CI!)
    if has_real_bundle {
        daemon.voice.set_worker_fault_injection_for_test(None);
    } else {
        daemon.voice.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
    }
    {
        let spawns_before = daemon.voice.worker_spawn_count();
        let st_recover = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_test"}));
        assert_eq!(st_recover["ok"], true, "next request after single crash must respawn worker and recover: {st_recover}");
        assert!(daemon.voice.worker_spawn_count() > spawns_before);
        let sample = st_recover["sampleOut"].as_str().unwrap_or("");
        assert!(sample.contains("Steam Deck"), "recovered worker output={sample}");
    }

    // 4. Two consecutive abnormal exits within 60s MUST open circuit breaker for current asset bundle!
    for (idx, fault) in ["crash_sigkill_self", "exit_nonzero"].iter().enumerate() {
        daemon
            .voice
            .set_worker_fault_injection_for_test(Some((*fault).to_string()));
        let s = daemon.handle_ipc_request(&serde_json::json!({
            "action": "voice_start",
            "source": "osk",
            "syntheticPcm": vec![1600i16; 5600],
        }));
        assert_eq!(s["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(320));
        let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_stop"}));

        let mut err_ev: Option<serde_json::Value> = None;
        let t_w = std::time::Instant::now();
        while t_w.elapsed() < std::time::Duration::from_secs(3) {
            daemon.pump_voice_events();
            for ev in daemon.take_broadcast_events_for_test() {
                if ev["phase"] == "error" {
                    err_ev = Some(ev);
                }
            }
            if err_ev.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let got = err_ev.expect("expected error event on consecutive worker crash");
        if idx == 0 {
            assert_eq!(got["errorCode"], VOICE_WORKER_CRASH_CODE);
            assert_eq!(got["circuitBreakerOpen"], false);
        } else {
            assert_eq!(got["errorCode"], VOICE_CIRCUIT_OPEN_CODE);
            assert_eq!(got["circuitBreakerOpen"], true);
        }
    }
    assert!(daemon.voice.is_circuit_breaker_open(&paths));

    // Subsequent local request while circuit is open MUST fail fast with 0 new worker spawns & 0 cloud fallback!
    daemon.voice.set_worker_fault_injection_for_test(None);
    let spawns_tripped = daemon.voice.worker_spawn_count();
    let blocked_by_cb = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1600i16; 5600],
    }));
    assert_eq!(blocked_by_cb["ok"], false);
    assert_eq!(blocked_by_cb["errorCode"], VOICE_CIRCUIT_OPEN_CODE);
    assert_eq!(blocked_by_cb["circuitBreakerOpen"], true);
    assert_eq!(
        daemon.voice.worker_spawn_count(),
        spawns_tripped,
        "tripped circuit breaker must not spawn another --voice-worker"
    );

    // 5. Updating asset bundle version lifts circuit breaker; verify 1.5s cancel grace -> SIGKILL + waitpid reap!
    {
        let tok_path = bdir.join("paraformer/tokens.txt");
        let mut tok_bytes = std::fs::read(&tok_path).unwrap();
        tok_bytes.push(b'\n');
        let tmp_tok = bdir.join("paraformer/tokens.txt.upd");
        std::fs::write(&tmp_tok, &tok_bytes).unwrap();
        std::fs::rename(&tmp_tok, &tok_path).unwrap();
    }
    assert!(
        !daemon.voice.is_circuit_breaker_open(&paths),
        "updated bundle fingerprint must reset asset circuit breaker"
    );

    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("hang_on_cancel".to_string()));
    let s_hang = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1600i16; 5600],
    }));
    assert_eq!(s_hang["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(320));
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_stop"}));

    let mut hung_pid: Option<u32> = None;
    let mut saw_stage2_hang = false;
    let t_h = std::time::Instant::now();
    while t_h.elapsed() < std::time::Duration::from_secs(3) {
        daemon.pump_voice_events();
        for ev in daemon.take_broadcast_events_for_test() {
            if ev["offlinePipeline"]["activeStage"] == 2 {
                saw_stage2_hang = true;
            }
        }
        if saw_stage2_hang
            && let Some(p) = daemon.voice.active_worker_pid()
        {
            hung_pid = Some(p);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let hpid = hung_pid.expect("expected hung --voice-worker pid");
    let t_cancel = std::time::Instant::now();
    let cancel_resp = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_cancel"}));
    assert_eq!(cancel_resp["ok"], true);
    assert_eq!(cancel_resp["canceled"], true);
    assert!(
        t_cancel.elapsed() < std::time::Duration::from_millis(100),
        "PTT cancel on main state machine must be non-blocking (<100ms)"
    );
    assert_eq!(daemon.voice.phase, "idle");

    // Wait past 1.5s grace period and verify hung worker PID was SIGKILLed and waitpid-reaped (no zombie!)
    let mut reaped = false;
    while t_cancel.elapsed() < std::time::Duration::from_millis(2600) {
        if daemon.voice.active_worker_pid().is_none()
            && unsafe { libc::kill(hpid as i32, 0) } != 0
        {
            reaped = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
    assert!(
        reaped,
        "hung --voice-worker (pid={hpid}) must be SIGKILLed and waitpid-reaped after 1.5s cancel grace"
    );

    // 6. Verify clean idle auto-exit (exit code 0, zero crash recorded) regardless of real vs CI mock bundle!
    if has_real_bundle {
        daemon.voice.set_worker_fault_injection_for_test(None);
    } else {
        daemon.voice.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
    }
    daemon.voice.set_worker_idle_timeout_ms_for_test(180);
    {
        let st_idle_run = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_test"}));
        assert_eq!(st_idle_run["ok"], true);
        let t_idle_wait = std::time::Instant::now();
        while t_idle_wait.elapsed() < std::time::Duration::from_millis(1500) {
            if daemon.voice.active_worker_pid().is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(
            daemon.voice.active_worker_pid().is_none(),
            "--voice-worker must cleanly auto-exit after idle timeout"
        );
        assert!(
            !daemon.voice.is_circuit_breaker_open(&paths),
            "clean idle auto-exit must never count as an abnormal crash"
        );
    }

    drop(daemon);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn test_para_shim_ort_singleton_single_dlopen_and_6step_munmap() {
    use crate::offline_voice::{ParaRecognizer, para_ort_dlopen_count, para_ort_singleton_state};

    let Some(staged) = locate_staged_offline_v2_bundle_for_test() else {
        return;
    };
    let mut synth = vec![0i16; 6400];
    for (i, slot) in synth.iter_mut().enumerate() {
        let ph = (i as f32) * 0.095;
        *slot = ((ph.sin() * 0.6 + (ph * 2.1).cos() * 0.4) * 3200.0) as i16;
    }

    let dlopen_before = para_ort_dlopen_count();
    for round in 0..3 {
        let rec = ParaRecognizer::load(&staged, 1).expect("load ParaRecognizer via para_shim.c");
        assert_eq!(para_ort_singleton_state(), 1, "ORT singleton must be READY (1)");
        let out = rec.decode_pcm16(&synth).expect("decode_pcm16");
        assert!(!out.is_empty(), "round {round} decode should succeed");
        drop(rec); // Exercises 6-step ReleaseSession -> ReleaseMemoryInfo -> munmap(ort_mmap) -> malloc_trim(0)
    }
    let dlopen_after = para_ort_dlopen_count();
    assert_eq!(
        dlopen_after,
        1,
        "para_shim.c process singleton must dlopen libonnxruntime.so at most once (before={dlopen_before}, after={dlopen_after})"
    );
}

#[test]
fn test_six_tuple_focus_commit_gate_and_privacy_dev_recording_reset() {
    use crate::engine_state::{IBUS_PURPOSE_PASSWORD, IBUS_PURPOSE_PIN, UiAction};
    use crate::paths::load_state;
    use crate::server::CoreDaemon;
    use crate::voice::{ResolvedVoiceConfig, VoiceWorkerEvent, is_dev_recording_allowed_by_env};

    let root = make_isolated_test_root_matching_fs(None, "six-tuple-focus-gate");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);

    // Seed legacy `devRecordingEnabled: true` in state.json to verify automatic privacy reset!
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": {
                "enabled": true,
                "mode": "local",
                "devRecordingEnabled": true
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let mut daemon = CoreDaemon::new(paths.clone(), true);
    if !is_dev_recording_allowed_by_env() {
        let persisted = load_state(&paths);
        assert_eq!(
            persisted["voice"]["devRecordingEnabled"],
            serde_json::Value::Bool(false),
            "daemon startup without KB_ALLOW_DEV_RECORDING=1 must reset legacy persisted devRecordingEnabled to false"
        );
        let rt_cfg = ResolvedVoiceConfig::load_runtime(
            &paths,
            serde_json::json!({"devRecordingEnabled": true}).as_object(),
        );
        assert!(
            !rt_cfg.dev_recording_enabled,
            "load_runtime must clamp dev_recording_enabled=false unless KB_ALLOW_DEV_RECORDING=1"
        );
    }

    let py1 = daemon.attach_mock_pinyin_engine_for_test();
    let py2 = daemon.attach_mock_pinyin_engine_for_test();
    let _en3 = daemon.attach_mock_english_engine_for_test();
    let _ = daemon.take_recorded_ui_actions_for_test();
    let _ = daemon.take_broadcast_events_for_test();

    let count_commits = |acts: &[(String, UiAction)]| -> Vec<(String, String)> {
        acts.iter()
            .filter_map(|(ep, a)| match a {
                UiAction::CommitText(t) => Some((ep.clone(), t.clone())),
                _ => None,
            })
            .collect()
    };

    // Case A: Exact 6-tuple match -> commits cleanly onto py1!
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let r_ok = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    assert_eq!(r_ok["ok"], true);
    let rid1 = r_ok["requestId"].as_u64().unwrap();
    let sid1 = r_ok["sessionId"].as_u64().unwrap();
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid1,
        session_id: sid1,
        text: "六元组匹配正常上屏".to_string(),
        latency_ms: 42,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    let commits_a = count_commits(&daemon.take_recorded_ui_actions_for_test());
    assert_eq!(
        commits_a,
        vec![(format!("/org/freedesktop/IBus/Engine/{py1}"), "六元组匹配正常上屏".to_string())]
    );
    let evs_a = daemon.take_broadcast_events_for_test();
    let ca = evs_a.iter().find(|e| e["phase"] == "committed").expect("committed event");
    assert_eq!(ca["committedViaIbus"], true);
    let _ = daemon.voice.cancel_session();

    // Case B: FocusOut mid-flight -> strictly blocked (0 CommitText, text=="", commitBlockedReason=="engine_focus_changed")
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let r_fo = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    let (rid2, sid2) = (r_fo["requestId"].as_u64().unwrap(), r_fo["sessionId"].as_u64().unwrap());
    daemon.simulate_focus_out_for_test(py1);
    let _ = daemon.take_broadcast_events_for_test();
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid2,
        session_id: sid2,
        text: "失焦绝不串窗".to_string(),
        latency_ms: 35,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    assert!(count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty());
    let ev_fo = daemon
        .take_broadcast_events_for_test()
        .into_iter()
        .find(|e| e["commitBlocked"] == true)
        .expect("expected commitBlocked event on FocusOut");
    assert_eq!(ev_fo["committedViaIbus"], false);
    assert_eq!(ev_fo["text"], "");
    assert_eq!(ev_fo["commitBlockedReason"], "engine_focus_changed");
    let _ = daemon.voice.cancel_session();

    // Case C: FocusOut then FocusIn back to SAME engine py1 (focus_epoch bumped) -> strictly blocked!
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let r_re = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    let (rid3, sid3) = (r_re["requestId"].as_u64().unwrap(), r_re["sessionId"].as_u64().unwrap());
    daemon.simulate_focus_out_for_test(py1);
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let _ = daemon.take_broadcast_events_for_test();
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid3,
        session_id: sid3,
        text: "切出再切回同引擎也必须拦截".to_string(),
        latency_ms: 30,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    assert!(count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty());
    let ev_re = daemon
        .take_broadcast_events_for_test()
        .into_iter()
        .find(|e| e["commitBlocked"] == true)
        .expect("expected commitBlocked on focus_epoch change");
    assert_eq!(ev_re["commitBlockedReason"], "focus_epoch_changed");
    let _ = daemon.voice.cancel_session();

    // Case D: Focus switched from py1 to py2 -> strictly blocked on BOTH py1 and py2!
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let r_sw = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    let (rid4, sid4) = (r_sw["requestId"].as_u64().unwrap(), r_sw["sessionId"].as_u64().unwrap());
    daemon.focus_mock_pinyin_engine_for_test(py2);
    let _ = daemon.take_broadcast_events_for_test();
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid4,
        session_id: sid4,
        text: "跨窗口串窗拦截".to_string(),
        latency_ms: 31,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    assert!(count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty());
    let ev_sw = daemon
        .take_broadcast_events_for_test()
        .into_iter()
        .find(|e| e["commitBlocked"] == true)
        .expect("expected commitBlocked on engine switch");
    assert_eq!(ev_sw["commitBlockedReason"], "engine_focus_changed");
    let _ = daemon.voice.cancel_session();

    // Case E: SetContentType changed to PASSWORD (8) and PIN (9) mid-flight -> strictly blocked!
    for &sens_purpose in &[IBUS_PURPOSE_PASSWORD, IBUS_PURPOSE_PIN] {
        daemon.simulate_set_content_type_for_test(py2, 0, 0);
        daemon.focus_mock_pinyin_engine_for_test(py2);
        let r_pw = daemon.handle_ipc_request(&serde_json::json!({
            "action": "voice_start",
            "source": "osk",
            "syntheticPcm": vec![0i16; 6400],
        }));
        assert_eq!(r_pw["ok"], true);
        let (rid_p, sid_p) = (r_pw["requestId"].as_u64().unwrap(), r_pw["sessionId"].as_u64().unwrap());
        daemon.simulate_set_content_type_for_test(py2, sens_purpose, 0);
        let _ = daemon.take_broadcast_events_for_test();
        daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
            request_id: rid_p,
            session_id: sid_p,
            text: "绝不能进密码或PIN框".to_string(),
            latency_ms: 28,
            offline_pipeline: None,
        });
        daemon.pump_voice_events();
        assert!(
            count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty(),
            "PASSWORD/PIN purpose={sens_purpose} MUST block CommitText"
        );
        let ev_pw = daemon
            .take_broadcast_events_for_test()
            .into_iter()
            .find(|e| e["commitBlocked"] == true)
            .expect("expected commitBlocked on PASSWORD/PIN");
        assert_eq!(ev_pw["committedViaIbus"], false);
        assert_eq!(ev_pw["text"], "");
        assert_eq!(ev_pw["commitBlockedReason"], "sensitive_input_purpose");
        let _ = daemon.voice.cancel_session();
    }
    daemon.simulate_set_content_type_for_test(py2, 0, 0);

    // Case F: Reset & OSK collapse mid-flight -> strictly blocked!
    for use_osk_collapse in [false, true] {
        daemon.focus_mock_pinyin_engine_for_test(py1);
        let r_rs = daemon.handle_ipc_request(&serde_json::json!({
            "action": "voice_start",
            "source": "osk",
            "syntheticPcm": vec![0i16; 6400],
        }));
        let (rid_r, sid_r) = (r_rs["requestId"].as_u64().unwrap(), r_rs["sessionId"].as_u64().unwrap());
        if use_osk_collapse {
            let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "osk_collapsed"}));
        } else {
            daemon.simulate_reset_for_test(py1);
        }
        let _ = daemon.take_broadcast_events_for_test();
        daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
            request_id: rid_r,
            session_id: sid_r,
            text: "收起软键盘或Reset后拦截".to_string(),
            latency_ms: 25,
            offline_pipeline: None,
        });
        daemon.pump_voice_events();
        assert!(count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty());
        let ev_rs = daemon
            .take_broadcast_events_for_test()
            .into_iter()
            .find(|e| e["commitBlocked"] == true)
            .expect("expected commitBlocked on Reset / OSK collapse");
        assert_eq!(ev_rs["commitBlockedReason"], "focus_epoch_changed");
        let _ = daemon.voice.cancel_session();
    }

    // Case G: Cancel request 1, start request 2, late request 1 Completed arrives BEFORE request 2!
    daemon.focus_mock_pinyin_engine_for_test(py1);
    let r_a = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    let (rid_a, sid_a) = (r_a["requestId"].as_u64().unwrap(), r_a["sessionId"].as_u64().unwrap());
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_cancel"}));

    let r_b = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![0i16; 6400],
    }));
    let (rid_b, sid_b) = (r_b["requestId"].as_u64().unwrap(), r_b["sessionId"].as_u64().unwrap());
    assert!(rid_b > rid_a);
    let _ = daemon.take_recorded_ui_actions_for_test();
    let _ = daemon.take_broadcast_events_for_test();

    // Late request A arrives first -> MUST be blocked without disturbing request B!
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid_a,
        session_id: sid_a,
        text: "已取消旧请求迟到结果".to_string(),
        latency_ms: 90,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    assert!(
        count_commits(&daemon.take_recorded_ui_actions_for_test()).is_empty(),
        "canceled late request A must NEVER commit"
    );
    let ev_late_a = daemon
        .take_broadcast_events_for_test()
        .into_iter()
        .find(|e| e["requestId"] == rid_a && e["commitBlocked"] == true)
        .expect("expected commitBlocked diagnostic for late request A");
    assert_eq!(ev_late_a["committedViaIbus"], false);
    assert_eq!(ev_late_a["commitBlockedReason"], "request_canceled");
    assert_eq!(
        ev_late_a["telemetryOnly"],
        true,
        "blocked late request A while B is active must mark telemetryOnly=true so B's waveform stays alive"
    );

    // Now active request B completes -> commits cleanly!
    daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
        request_id: rid_b,
        session_id: sid_b,
        text: "新请求精准上屏".to_string(),
        latency_ms: 48,
        offline_pipeline: None,
    });
    daemon.pump_voice_events();
    let commits_b = count_commits(&daemon.take_recorded_ui_actions_for_test());
    assert_eq!(
        commits_b,
        vec![(format!("/org/freedesktop/IBus/Engine/{py1}"), "新请求精准上屏".to_string())]
    );
    let _ = daemon.voice.cancel_session();

    drop(daemon);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn test_stage2_firered_vad_silence_valley_chunking_invariants_18s_to_60s() {
    use crate::offline_voice::{
        OFFLINE_CANCELED_ERR, STAGE2_FAST_MAX_SAMPLES, STAGE2_MAX_RUNS,
        STAGE2_MIN_SEARCH_SAMPLES, STAGE2_MIN_TAIL_SAMPLES, VAD_HOP_SAMPLES,
        decode_stage2_chunks_atomic, plan_vad_silence_chunks, vad_frame_center_in_trimmed,
    };
    use std::sync::atomic::AtomicBool;

    let assert_chunk_invariants = |total_len: usize, windows: &[(usize, usize)]| {
        assert!(!windows.is_empty() && windows.len() <= STAGE2_MAX_RUNS, "len={total_len} windows={windows:?}");
        assert_eq!(windows[0].0, 0);
        assert_eq!(windows.last().unwrap().1, total_len);
        for (i, &(s, e)) in windows.iter().enumerate() {
            assert!(e > s, "empty window at {i}: {windows:?}");
            let wlen = e - s;
            assert!(
                wlen <= STAGE2_FAST_MAX_SAMPLES,
                "window {i} exceeds 18.0s cap: {wlen} > {STAGE2_FAST_MAX_SAMPLES} (total={total_len})"
            );
            if total_len > STAGE2_FAST_MAX_SAMPLES {
                if i + 1 < windows.len() {
                    assert!(
                        wlen >= STAGE2_MIN_SEARCH_SAMPLES,
                        "non-final window {i} shorter than 8.0s: {wlen} (total={total_len})"
                    );
                } else {
                    assert!(
                        wlen >= STAGE2_MIN_TAIL_SAMPLES,
                        "tail window shorter than 4.0s: {wlen} < {STAGE2_MIN_TAIL_SAMPLES} (total={total_len})"
                    );
                }
            }
            if i > 0 {
                assert_eq!(
                    windows[i - 1].1,
                    s,
                    "adjacent windows must be strictly contiguous half-open [start, end) with 0 overlap"
                );
            }
        }
    };

    // 1. <= 18.0s fast path
    for fast_len in [1_600usize, 192_000, 288_000] {
        let probs = vec![0.1f32; fast_len / VAD_HOP_SAMPLES + 4];
        let w = plan_vad_silence_chunks(fast_len, 0, &probs);
        assert_eq!(w, vec![(0, fast_len)]);
    }

    // 2. Boundary & dense sweep from 18s+1 (288,001) to 60s (960,000) across Tier 1, Tier 2, and forced non-stop cuts
    let mut test_lengths = vec![
        288_001usize,
        288_002,
        289_600,
        351_999,
        352_000,
        352_001,
        384_000,
        480_000,
        576_000,
        576_001,
        640_000,
        768_000,
        864_000,
        959_999,
        960_000,
    ];
    for step_s in (19..=60).step_by(1) {
        test_lengths.push(step_s * 16_000 - 1);
        test_lengths.push(step_s * 16_000);
    }

    for &tlen in &test_lengths {
        if tlen > 960_000 {
            continue;
        }
        let n_frames = tlen / VAD_HOP_SAMPLES + 40;

        // (a) Non-stop continuous speech (p = 0.92 everywhere, periodic local dips)
        let mut continuous_probs = vec![0.92f32; n_frames];
        for f in (500..n_frames).step_by(733) {
            for d in 0..10 {
                if f + d < n_frames {
                    continuous_probs[f + d] = 0.62;
                }
            }
        }
        let w_cont = plan_vad_silence_chunks(tlen, 0, &continuous_probs);
        assert_chunk_invariants(tlen, &w_cont);

        // (b) Non-zero trim_start_sample offset
        let trim_off = 35 * VAD_HOP_SAMPLES;
        let w_off = plan_vad_silence_chunks(tlen, trim_off, &continuous_probs);
        assert_chunk_invariants(tlen, &w_off);

        // (c) Tier 1 (>= 24 frames p <= 0.25) valleys every ~11.8s
        let mut tier1_probs = vec![0.88f32; n_frames];
        for valley_sec in [11.8f64, 23.6, 35.4, 47.2] {
            let center_frame = ((valley_sec * 16_000.0) as usize) / VAD_HOP_SAMPLES;
            for f in center_frame.saturating_sub(15)..=(center_frame + 15) {
                if f < n_frames {
                    tier1_probs[f] = 0.10;
                }
            }
        }
        let w_t1 = plan_vad_silence_chunks(tlen, 0, &tier1_probs);
        assert_chunk_invariants(tlen, &w_t1);

        // (d) Tier 2 (14 frames p = 0.34 <= 0.40, no Tier 1 valley)
        let mut tier2_probs = vec![0.88f32; n_frames];
        for valley_sec in [12.2f64, 24.4, 36.6, 48.8] {
            let center_frame = ((valley_sec * 16_000.0) as usize) / VAD_HOP_SAMPLES;
            for f in center_frame.saturating_sub(7)..(center_frame + 7) {
                if f < n_frames {
                    tier2_probs[f] = 0.34;
                }
            }
        }
        let w_t2 = plan_vad_silence_chunks(tlen, 0, &tier2_probs);
        assert_chunk_invariants(tlen, &w_t2);
    }

    // B08: Independent hand-calculated sample constants verifying exact `160 * i + 200 - trim_start` (clamped to [0, trimmed_len])!
    assert_eq!(vad_frame_center_in_trimmed(0, 0, 384_000), 200);
    assert_eq!(vad_frame_center_in_trimmed(4, 0, 384_000), 840);
    assert_eq!(vad_frame_center_in_trimmed(1250, 0, 384_000), 200_200);
    assert_eq!(vad_frame_center_in_trimmed(0, 5_600, 384_000), 0);
    assert_eq!(vad_frame_center_in_trimmed(35, 5_600, 384_000), 200);
    assert_eq!(vad_frame_center_in_trimmed(1250, 5_600, 384_000), 194_600);
    assert_eq!(vad_frame_center_in_trimmed(3000, 0, 384_000), 384_000);

    // Exact 24-frame Tier 1 valley (f=1188..=1211, trim_start=0):
    // Hand math: v_lo = 160*1188 + 200 - 80 = 190_200; v_hi = 160*1211 + 200 + 80 = 194_040;
    // margin = 12*160 = 1_920 -> core = [192_120, 192_120] -> cut MUST equal 192_120!
    {
        let tlen = 24 * 16_000;
        let mut probs = vec![0.95f32; tlen / 160 + 10];
        for f in 1188..=1211 {
            probs[f] = 0.20;
        }
        let w = plan_vad_silence_chunks(tlen, 0, &probs);
        assert_eq!(w, vec![(0, 192_120), (192_120, tlen)]);
    }

    // Exact 12-frame Tier 2 valley (f=1194..=1205, p=0.38 <= 0.40, trim_start=0):
    // Hand math: v_lo = 160*1194 + 120 = 191_160; v_hi = 160*1205 + 280 = 193_080;
    // margin = 6*160 = 960 -> core = [192_120, 192_120] -> cut MUST equal 192_120!
    {
        let tlen = 24 * 16_000;
        let mut probs = vec![0.95f32; tlen / 160 + 10];
        for f in 1194..=1205 {
            probs[f] = 0.38;
        }
        let w = plan_vad_silence_chunks(tlen, 0, &probs);
        assert_eq!(w, vec![(0, 192_120), (192_120, tlen)]);
    }

    // Non-zero trim_start_sample = 5_600 (35 frames) with 24-frame Tier 1 valley at raw frames f=1223..=1246:
    // Hand math: v_lo = 160*1223 + 120 - 5_600 = 190_200; v_hi = 160*1246 + 280 - 5_600 = 194_040 -> cut MUST equal 192_120!
    {
        let tlen = 24 * 16_000;
        let trim_start = 5_600usize;
        let mut probs = vec![0.95f32; (tlen + trim_start) / 160 + 10];
        for f in 1223..=1246 {
            probs[f] = 0.15;
        }
        let w = plan_vad_silence_chunks(tlen, trim_start, &probs);
        assert_eq!(w, vec![(0, 192_120), (192_120, tlen)]);
    }

    // 30-frame Tier 1 valley at f=1250..1280 (hand math: v_lo = 200_120, v_hi = 204_920, margin = 1_920 -> [202_040, 203_000]):
    // Closest point to 192_000 in [202_040, 203_000] is 202_040!
    {
        let tlen = 24 * 16_000;
        let mut probs = vec![0.95f32; tlen / 160 + 10];
        for f in 1250..1280 {
            probs[f] = 0.05;
        }
        let w = plan_vad_silence_chunks(tlen, 0, &probs);
        assert_eq!(w, vec![(0, 202_040), (202_040, tlen)]);
    }

    // 3. Whole-utterance atomicity: mid-window error or cancel discards ALL partial transcripts!
    let dummy_pcm = vec![100i16; 40 * 16_000]; // 40.0s -> 4 chunks
    let dummy_probs = vec![0.85f32; dummy_pcm.len() / VAD_HOP_SAMPLES + 8];
    let mut calls = 0usize;
    let err_res = decode_stage2_chunks_atomic(&dummy_pcm, 0, &dummy_probs, None, |_slice| {
        calls += 1;
        if calls == 2 {
            Err("ORT Stage 2 chunk #2 failed".to_string())
        } else {
            Ok(format!("片段{calls}"))
        }
    });
    assert!(err_res.is_err(), "failure on chunk 2 MUST abort entire utterance atomically");
    assert_eq!(calls, 2, "must stop immediately on failing sub-window");

    let cancel_flag = AtomicBool::new(false);
    let mut c_calls = 0usize;
    let cancel_res = decode_stage2_chunks_atomic(
        &dummy_pcm,
        0,
        &dummy_probs,
        Some(&cancel_flag),
        |_slice| {
            c_calls += 1;
            if c_calls == 1 {
                cancel_flag.store(true, std::sync::atomic::Ordering::Release);
            }
            Ok("半截残句".to_string())
        },
    );
    assert_eq!(cancel_res.unwrap_err(), OFFLINE_CANCELED_ERR);
    assert_eq!(c_calls, 1);
}

fn build_synthetic_aicb_v1_model_bytes(kind: u32, n_layers: usize, vocab_size: usize, out_dim: usize) -> Vec<u8> {
    let align64 = |x: usize| (x + 63) & !63;
    let d = 768usize;
    let heads = 12usize;
    let ff = 3072usize;
    let max_pos = 512usize;
    let type_vocab = 2usize;

    let mut buf = vec![0u8; 64];
    buf[..8].copy_from_slice(b"AICB\x01\x00\x00\x00");
    let put_u32 = |b: &mut [u8], off: usize, v: u32| b[off..off + 4].copy_from_slice(&v.to_le_bytes());
    let put_f32 = |b: &mut [u8], off: usize, v: f32| b[off..off + 4].copy_from_slice(&v.to_le_bytes());
    put_u32(&mut buf, 8, kind);
    put_u32(&mut buf, 12, vocab_size as u32);
    put_u32(&mut buf, 16, max_pos as u32);
    put_u32(&mut buf, 20, type_vocab as u32);
    put_u32(&mut buf, 24, d as u32);
    put_u32(&mut buf, 28, heads as u32);
    put_u32(&mut buf, 32, ff as u32);
    put_u32(&mut buf, 36, n_layers as u32);
    put_u32(&mut buf, 40, out_dim as u32);
    put_f32(&mut buf, 44, 0.02);
    put_f32(&mut buf, 48, 0.015);
    put_f32(&mut buf, 52, 0.01);
    buf[56] = 128;
    buf[57] = 128;
    buf[58] = 128;

    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut next_u8 = || -> u8 {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed & 0xff) as u8
    };

    let push_blk_i8 = |b: &mut Vec<u8>, bytes: usize, rng: &mut dyn FnMut() -> u8| {
        let pad = align64(b.len()) - b.len();
        b.resize(b.len() + pad, 0);
        b.reserve(bytes);
        for _ in 0..bytes {
            let v = ((rng() % 31) as i16 - 15) as i8;
            b.push(v as u8);
        }
    };
    let push_blk_u8 = |b: &mut Vec<u8>, bytes: usize, rng: &mut dyn FnMut() -> u8| {
        let pad = align64(b.len()) - b.len();
        b.resize(b.len() + pad, 0);
        b.reserve(bytes);
        for _ in 0..bytes {
            b.push(112 + (rng() % 32));
        }
    };
    let push_blk_f32 = |b: &mut Vec<u8>, count: usize, val_fn: &dyn Fn(usize) -> f32| {
        let pad = align64(b.len()) - b.len();
        b.resize(b.len() + pad, 0);
        b.reserve(count * 4);
        for i in 0..count {
            b.extend_from_slice(&val_fn(i).to_le_bytes());
        }
    };
    let push_qlin = |b: &mut Vec<u8>, rows: usize, cols: usize, rng: &mut dyn FnMut() -> u8| {
        push_blk_i8(b, rows * cols, rng);
        push_blk_f32(b, rows, &|i| 0.003 + ((i % 7) as f32) * 0.0004);
        push_blk_f32(b, rows, &|i| ((i as isize % 5) - 2) as f32 * 0.01);
    };

    push_blk_u8(&mut buf, vocab_size * d, &mut next_u8);
    push_blk_u8(&mut buf, max_pos * d, &mut next_u8);
    push_blk_u8(&mut buf, type_vocab * d, &mut next_u8);
    push_blk_f32(&mut buf, d, &|_| 1.0);
    push_blk_f32(&mut buf, d, &|_| 0.0);

    for _ in 0..n_layers {
        push_qlin(&mut buf, d, d, &mut next_u8); // wq
        push_qlin(&mut buf, d, d, &mut next_u8); // wk
        push_qlin(&mut buf, d, d, &mut next_u8); // wv
        push_qlin(&mut buf, d, d, &mut next_u8); // wo
        push_qlin(&mut buf, ff, d, &mut next_u8); // ff1
        push_qlin(&mut buf, d, ff, &mut next_u8); // ff2
        push_blk_f32(&mut buf, d, &|_| 1.0);
        push_blk_f32(&mut buf, d, &|_| 0.0);
        push_blk_f32(&mut buf, d, &|_| 1.0);
        push_blk_f32(&mut buf, d, &|_| 0.0);
    }

    if kind == 1 {
        push_qlin(&mut buf, d, d, &mut next_u8);
        push_blk_f32(&mut buf, d, &|_| 1.0);
        push_blk_f32(&mut buf, d, &|_| 0.0);
        push_qlin(&mut buf, out_dim, d, &mut next_u8);
    } else {
        push_qlin(&mut buf, out_dim, d, &mut next_u8);
    }
    buf
}

#[test]
fn test_short_ptt_under_160ms_triggers_zero_prewarm_and_bert_scratch_equivalence_under_20mb() {
    use crate::offline_voice::bert_clean::{
        BERT_SCRATCH_MAX_BYTES, BERT_SCRATCH_MAX_PACKED_ROWS, BertModel, BertScratch, SpeechCleaner,
    };
    use crate::voice::{VoiceEngine, VoiceInputContext};

    let staged = locate_staged_offline_v2_bundle_for_test();
    let root = make_isolated_test_root_matching_fs(staged.as_deref(), "prewarm-and-bert-scratch");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    let has_real = populate_mock_or_real_offline_bundle(&paths, staged.as_deref());

    // Part A: `< 160ms` short press + release AND `< 160ms` short press + cancel -> 0 ORT prewarms, 0 worker spawns!
    {
        let mut eng = VoiceEngine::new();
        // 1) 80ms synthetic capture + immediate stop_session (< 160ms)
        let s1 = eng.start_session(
            &paths,
            false,
            VoiceInputContext::Prose,
            Some(vec![900i16; 1280]), // 80ms < 160ms
        );
        assert_eq!(s1["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(35));
        let _ = eng.stop_session();

        // 2) Short press + cancel at 50ms (< 160ms)
        let s2 = eng.start_session(
            &paths,
            false,
            VoiceInputContext::Prose,
            Some(vec![900i16; 8000]),
        );
        assert_eq!(s2["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(50));
        let _ = eng.cancel_session();

        // Wait past the 300ms delayed prewarm window to ensure zero late timer dispatch!
        std::thread::sleep(std::time::Duration::from_millis(360));
        let _ = eng.drain_events();
        assert_eq!(
            eng.prewarm_dispatch_count(),
            0,
            "< 160ms short press + stop/cancel must trigger 0 ORT prewarm dispatches"
        );
        assert_eq!(
            eng.worker_spawn_count(),
            0,
            "< 160ms short press + stop/cancel must spawn 0 --voice-worker processes"
        );
        assert!(eng.active_worker_pid().is_none());
    }

    // Part B1: Synthetic AICB v1 INT8 bit-for-bit `BertScratch` equivalence & <= 20 MiB peak footprint (even at 512 tokens!)
    {
        let synth_mlm_path = root.join("synth_mlm.aicb");
        let aicb_bytes = build_synthetic_aicb_v1_model_bytes(1, 2, 128, 128);
        std::fs::write(&synth_mlm_path, &aicb_bytes).unwrap();
        let model = BertModel::load(&synth_mlm_path).expect("load synthetic AICB v1 model");

        let synth_1l_path = root.join("synth_mlm_1l.aicb");
        std::fs::write(&synth_1l_path, build_synthetic_aicb_v1_model_bytes(1, 1, 128, 128)).unwrap();
        let model_1l = BertModel::load(&synth_1l_path).expect("load 1-layer synthetic AICB v1 model");

        let mut scratch = BertScratch::new();
        // Multi-sequence 2-layer packed batch + full 512-row stress test on the SAME reused BertScratch!
        let seq1: Vec<u16> = (0..11u16).map(|i| (i * 7 + 3) % 120).collect();
        let seq2: Vec<u16> = (0..17u16).map(|i| (i * 5 + 11) % 120).collect();
        let seq3: Vec<u16> = (0..23u16).map(|i| (i * 3 + 17) % 120).collect();
        let packed_a: [&[u16]; 3] = [&seq1[..], &seq2[..], &seq3[..]];

        let (ref_a, ref_offs_a) = model.encode_packed_unbuffered_reference(&packed_a);
        let rows_a = model.encode_packed_into(&packed_a, &mut scratch);
        assert_eq!(ref_offs_a, scratch.offsets);
        assert_eq!(ref_a.len(), rows_a * 768);
        assert_eq!(ref_a.len(), scratch.hidden.len());
        for (idx, (&r, &s)) in ref_a.iter().zip(scratch.hidden.iter()).enumerate() {
            assert_eq!(
                r.to_bits(),
                s.to_bits(),
                "BertScratch output diverged at index {idx}: ref={r} scratch={s}"
            );
        }

        // Reuse the exact same scratch on a max-capacity 512-token batch and verify <= 20 MiB cap!
        let seq_max: Vec<u16> = (0..BERT_SCRATCH_MAX_PACKED_ROWS)
            .map(|i| ((i * 13 + 5) % 120) as u16)
            .collect();
        let packed_max: [&[u16]; 1] = [&seq_max[..]];
        let (ref_max, ref_offs_max) = model_1l.encode_packed_unbuffered_reference(&packed_max);
        let rows_max = model_1l.encode_packed_into(&packed_max, &mut scratch);
        assert_eq!(ref_offs_max, scratch.offsets);
        assert_eq!(ref_max.len(), rows_max * 768);
        assert_eq!(ref_max.len(), scratch.hidden.len());
        for (idx, (&r, &s)) in ref_max.iter().zip(scratch.hidden.iter()).enumerate() {
            assert_eq!(
                r.to_bits(),
                s.to_bits(),
                "512-row BertScratch output diverged at index {idx}: ref={r} scratch={s}"
            );
        }
        assert!(
            scratch.allocated_bytes() <= BERT_SCRATCH_MAX_BYTES,
            "BertScratch allocated_bytes={} exceeds 20 MiB cap ({})",
            scratch.allocated_bytes(),
            BERT_SCRATCH_MAX_BYTES
        );
        assert!(
            scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES,
            "BertScratch peak_allocated_bytes={} exceeds 20 MiB cap ({})",
            scratch.peak_allocated_bytes(),
            BERT_SCRATCH_MAX_BYTES
        );
    }

    // Part B2: Real 12-layer AICB v1 MLM + FireRedPunc token-for-token & bit-for-bit equivalence when staged!
    if has_real {
        let bdir = paths.bundles_dir().join("voice-zh-offline");
        let real_mlm = BertModel::load(&bdir.join("bert_mlm.aicb")).expect("load real bert_mlm.aicb");
        let mut scratch = BertScratch::new();
        let sample_ids: Vec<u16> = vec![101, 2769, 3221, 103, 4638, 6821, 702, 3300, 3857, 102];
        let packed: [&[u16]; 1] = [&sample_ids[..]];
        let (ref_h, _) = real_mlm.encode_packed_unbuffered_reference(&packed);
        real_mlm.encode_packed_into(&packed, &mut scratch);
        for (idx, (&r, &s)) in ref_h.iter().zip(scratch.hidden.iter()).enumerate() {
            assert_eq!(r.to_bits(), s.to_bits(), "real 12-layer MLM bit mismatch at {idx}");
        }

        let cleaner = SpeechCleaner::load_stage4(
            &bdir.join("lexicon.aicl"),
            &bdir.join("bert_mlm.aicb"),
            Some(bdir.join("firered_punc.aicb")),
        )
        .expect("load real SpeechCleaner");
        for utterance in [
            "今天在 steam deck 上测试本地离线语音转写和标点恢复",
            "请帮我打开设置检查 wifi 连接状态然后开始推理",
        ] {
            let baseline_out = cleaner.clean(utterance);
            let reused_out = cleaner.clean_with_scratch(utterance, true, &mut scratch);
            assert_eq!(
                baseline_out, reused_out,
                "SpeechCleaner::clean_with_scratch must be 100% token-identical to baseline"
            );
        }
        assert!(scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES);
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn test_b01_b07_async_voice_test_nonblocking_timeout_and_same_turn_control_priority() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::engine_state::UiAction;
    use crate::server::CoreDaemon;
    use crate::voice::{VOICE_TEST_TIMEOUT_CODE, VoiceWorkerEvent};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    let root = make_isolated_test_root_matching_fs(None, "b01-b07-async-eventloop");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": { "enabled": true, "mode": "local" }
        }))
        .unwrap(),
    )
    .unwrap();

    // Part 1: B07.1 — Verify `set_trigger_watch(active=false)` bumps `focus_epoch` even when hidraw was NOT open,
    // AND verify `voice_cancel` purges any already-queued `Completed` event so zero CommitText occurs!
    {
        let mut daemon = CoreDaemon::new(paths.clone(), true);
        let py_id = daemon.attach_mock_pinyin_engine_for_test();
        assert!(!daemon.trigger.is_open());
        let ep0 = daemon.focus_epoch;
        let tw_resp = daemon.handle_ipc_request(&serde_json::json!({
            "action": "set_trigger_watch",
            "active": false,
        }));
        assert_eq!(tw_resp["ok"], true);
        assert!(
            daemon.focus_epoch > ep0,
            "B07.1: set_trigger_watch(active=false) MUST increment focus_epoch even when hidraw is not open"
        );

        // Start a session, enqueue Completed BEFORE voice_cancel, then call voice_cancel BEFORE pump_voice_events
        daemon.focus_mock_pinyin_engine_for_test(py_id);
        let st = daemon.handle_ipc_request(&serde_json::json!({
            "action": "voice_start",
            "source": "osk",
            "syntheticPcm": vec![0i16; 6400],
        }));
        let rid = st["requestId"].as_u64().unwrap();
        let sid = st["sessionId"].as_u64().unwrap();
        let _ = daemon.take_recorded_ui_actions_for_test();
        daemon.voice.enqueue_worker_event_for_test(VoiceWorkerEvent::Completed {
            request_id: rid,
            session_id: sid,
            text: "同轮取消前已入队的Completed绝不能上屏".to_string(),
            latency_ms: 12,
            offline_pipeline: None,
        });
        let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_cancel"}));
        daemon.pump_voice_events();
        let commits: Vec<_> = daemon
            .take_recorded_ui_actions_for_test()
            .into_iter()
            .filter(|(_, a)| matches!(a, UiAction::CommitText(_)))
            .collect();
        assert!(
            commits.is_empty(),
            "B07.1: same-turn voice_cancel before pump_voice_events MUST block/purge queued Completed!"
        );
    }

    // Part 2: B01 — Live `run_event_loop` over real Unix IPC socket:
    // While `voice_test` is hung inside `--voice-worker`, concurrent `ping` & `commit_text` IPC calls
    // MUST return in < 80ms (zero main-loop stall), and `voice_test` MUST hard-timeout, SIGKILL+reap
    // the hung worker, and count toward the 2-strike abnormal circuit breaker (B03)!
    let sock_path = paths.ibus_socket_file();
    let listener = CoreDaemon::bind_ipc_socket(&sock_path, true).expect("bind_ipc_socket");
    let mut daemon = CoreDaemon::new(paths.clone(), true);
    let _py_id = daemon.attach_mock_pinyin_engine_for_test();
    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("hang_on_cancel".to_string()));
    daemon.voice.set_voice_test_timeout_ms_for_test(750);

    let loop_handle = std::thread::spawn(move || {
        daemon.run_event_loop(listener);
        daemon
    });

    let send_ipc = |req: &serde_json::Value| -> serde_json::Value {
        let mut s = UnixStream::connect(&sock_path).expect("connect ipc");
        s.set_read_timeout(Some(std::time::Duration::from_secs(4))).unwrap();
        let mut line = serde_json::to_vec(req).unwrap();
        line.push(b'\n');
        s.write_all(&line).unwrap();
        let mut r = BufReader::new(s);
        let mut out = String::new();
        r.read_line(&mut out).unwrap();
        serde_json::from_str(out.trim()).expect("valid json ipc reply")
    };

    // Wait for `run_event_loop` initial trie warmup to finish entering `poll()` loop
    assert_eq!(send_ipc(&serde_json::json!({"action": "ping"}))["ok"], true);

    // Launch slow/hung `voice_test` #1 (750ms timeout) on a client socket WITHOUT blocking on its read yet
    let mut vt_stream1 = UnixStream::connect(&sock_path).expect("connect voice_test #1");
    vt_stream1
        .set_read_timeout(Some(std::time::Duration::from_secs(4)))
        .unwrap();
    vt_stream1
        .write_all(b"{\"action\":\"voice_test\"}\n")
        .unwrap();

    // Give event loop 40ms to accept & dispatch `voice_test` to `--voice-worker`
    std::thread::sleep(std::time::Duration::from_millis(40));

    // Prove main event loop is 100% responsive while `voice_test` is hung in `--voice-worker`!
    let t_ping = std::time::Instant::now();
    let ping_reply = send_ipc(&serde_json::json!({"action": "ping"}));
    let ping_ms = t_ping.elapsed().as_millis();
    assert_eq!(ping_reply["ok"], true);
    assert!(
        ping_ms < 120,
        "B01: ping during hung voice_test took {ping_ms}ms (main event loop must NOT block on voice_test!)"
    );

    let t_commit = std::time::Instant::now();
    let commit_reply = send_ipc(&serde_json::json!({"action": "commit_text", "text": "主循环不卡死"}));
    assert_eq!(commit_reply["ok"], true);
    assert!(t_commit.elapsed().as_millis() < 120);

    // Now read `voice_test` #1 completion -> structured hard-timeout JSON!
    let mut vt_out1 = String::new();
    BufReader::new(vt_stream1).read_line(&mut vt_out1).unwrap();
    let vt_json1: serde_json::Value = serde_json::from_str(vt_out1.trim()).unwrap();
    assert_eq!(vt_json1["ok"], false, "vt_json1={vt_json1}");
    assert_eq!(vt_json1["timedOut"], true);
    assert_eq!(vt_json1["errorCode"], VOICE_TEST_TIMEOUT_CODE);
    assert_eq!(vt_json1["circuitBreakerOpen"], false);

    // B03: A 2nd consecutive `voice_test` hard-timeout within 60s MUST open the circuit breaker!
    let vt_json2 = send_ipc(&serde_json::json!({"action": "voice_test"}));
    assert_eq!(vt_json2["ok"], false);
    assert_eq!(vt_json2["timedOut"], true);
    assert_eq!(vt_json2["errorCode"], VOICE_TEST_TIMEOUT_CODE);
    assert_eq!(
        vt_json2["circuitBreakerOpen"],
        true,
        "B03: 2nd consecutive voice_test timeout within 60s must trip circuit breaker: {vt_json2}"
    );

    let quit_reply = send_ipc(&serde_json::json!({"action": "shutdown"}));
    assert_eq!(quit_reply["ok"], true);
    let finished_daemon = loop_handle.join().expect("join daemon loop");
    assert!(finished_daemon.voice.is_circuit_breaker_open(&paths));
    drop(finished_daemon);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn test_b02_b03_b04_b05_b06_cancelling_nonreuse_prewarm_circuit_zombie_free_fd_allowlist_and_lease_strict() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::offline_voice::BundleLeaseGuard;
    use crate::server::CoreDaemon;
    use crate::voice::{VOICE_CIRCUIT_OPEN_CODE, offline_voice_bundle_dir};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::io::AsRawFd;

    let root = make_isolated_test_root_matching_fs(None, "b02-b06-hardening");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": { "enabled": true, "mode": "local" }
        }))
        .unwrap(),
    )
    .unwrap();
    let bdir = offline_voice_bundle_dir(&paths);

    // 1. [B06] Strict `.lease` regular-file-only + O_NONBLOCK FIFO non-blocking refusal + read-only fail-closed!
    {
        let lease_p = bdir.join(".lease");
        let _ = std::fs::remove_file(&lease_p);

        // Named pipe (FIFO) at `.lease` MUST NOT block `openat` (thanks to O_NONBLOCK) and MUST fail-closed (`!S_ISREG`)!
        let c_fifo = std::ffi::CString::new(lease_p.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
        let t_fifo = std::time::Instant::now();
        let fifo_res = BundleLeaseGuard::acquire(&bdir);
        assert!(fifo_res.is_err(), "B06: FIFO .lease must fail-closed");
        assert!(
            t_fifo.elapsed() < std::time::Duration::from_millis(100),
            "B06: O_NONBLOCK must prevent FIFO openat from blocking"
        );
        std::fs::remove_file(&lease_p).unwrap();

        if unsafe { libc::geteuid() } != 0 {
            // Even when `.installed.json` exists, a read-only `0o555` bundle dir WITHOUT `.lease` MUST fail-closed
            // (NEVER fall back to locking `.installed.json` or the directory fd)!
            std::fs::write(bdir.join(".installed.json"), b"{}").unwrap();
            std::fs::set_permissions(&bdir, std::fs::Permissions::from_mode(0o555)).unwrap();
            let ro_missing = BundleLeaseGuard::acquire(&bdir);
            assert!(
                ro_missing.is_err(),
                "B06: read-only bundle dir without .lease MUST fail-closed instead of locking .installed.json/dir"
            );

            // Restore 0o755 to pre-create `.lease`, then chmod 0o555 -> read-only fallback opens the SAME `.lease` inode!
            std::fs::set_permissions(&bdir, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::write(&lease_p, b"").unwrap();
            std::fs::set_permissions(&bdir, std::fs::Permissions::from_mode(0o555)).unwrap();
            let ro_ok = BundleLeaseGuard::acquire(&bdir).expect("B06: pre-existing .lease in 0o555 dir must lock");
            let probe = std::fs::OpenOptions::new().read(true).open(&lease_p).unwrap();
            let ex_rc = unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
            assert_ne!(ex_rc, 0, "B06: read-only fallback must hold flock on the exact .lease inode");
            drop(ro_ok);
            std::fs::set_permissions(&bdir, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    let mut daemon = CoreDaemon::new(paths.clone(), true);
    let _py_id = daemon.attach_mock_pinyin_engine_for_test();

    // 2. [B05.2 & B02] Open an intentional non-CLOEXEC pipe fd >= 3 in parent, start Request A (`hang_on_cancel`),
    // verify `--voice-worker` closed the leaked fd (`fd >= 3` strict allowlist), then immediately cancel A and
    // start Request B within 50ms (< 1.5s grace!) -> verify A's worker is NOT reused and is deterministically SIGKILL+reaped!
    let mut extra_pipe = [-1i32; 2];
    assert_eq!(unsafe { libc::pipe(extra_pipe.as_mut_ptr()) }, 0);
    // Explicitly clear FD_CLOEXEC on `extra_pipe[0]` to simulate a leaked third-party descriptor!
    unsafe {
        let _ = libc::fcntl(extra_pipe[0], libc::F_SETFD, 0);
        let _ = libc::fcntl(extra_pipe[1], libc::F_SETFD, libc::FD_CLOEXEC);
    }
    let leaked_fd_num = extra_pipe[0];
    assert!(leaked_fd_num >= 3);

    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("hang_on_cancel".to_string()));
    let sa = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(sa["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(320));
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_stop"}));

    let mut pid_a_opt: Option<u32> = None;
    let mut entered_hung_transcribe = false;
    let t0 = std::time::Instant::now();
    while t0.elapsed() < std::time::Duration::from_secs(3) {
        daemon.pump_voice_events();
        for ev in daemon.take_broadcast_events_for_test() {
            if ev["offlinePipeline"]["activeStage"] == 2 {
                entered_hung_transcribe = true;
            }
        }
        if entered_hung_transcribe
            && let Some(p) = daemon.voice.active_worker_pid()
        {
            pid_a_opt = Some(p);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    let pid_a = pid_a_opt.expect("worker A pid");

    // B05.2: Inspect `/proc/<pid_a>/fd` and verify `leaked_fd_num` was closed (or replaced only if it happened to be worker_fd,
    // which is impossible because `extra_pipe[0]` was already open in parent when `socketpair` allocated higher fds)!
    let proc_fd_dir = format!("/proc/{pid_a}/fd");
    if let Ok(rd) = std::fs::read_dir(&proc_fd_dir) {
        let mut child_fds: Vec<i32> = rd
            .flatten()
            .filter_map(|e| e.file_name().to_str()?.parse::<i32>().ok())
            .collect();
        child_fds.sort_unstable();
        assert!(
            !child_fds.contains(&leaked_fd_num),
            "B05.2: leaked non-CLOEXEC fd {leaked_fd_num} MUST be closed in --voice-worker! open fds={child_fds:?}"
        );
        for fd in child_fds.into_iter().filter(|&f| f >= 3) {
            if let Ok(target) = std::fs::read_link(format!("/proc/{pid_a}/fd/{fd}")) {
                let ts = target.to_string_lossy();
                let allowed = ts.starts_with("socket:[")
                    || ts.contains("kb_voice_pcm")
                    || ts.ends_with("/.lease");
                assert!(
                    allowed,
                    "B05.2: unexpected descriptor fd={fd} -> {ts} inside --voice-worker!"
                );
            }
        }
    }
    unsafe {
        libc::close(extra_pipe[0]);
        libc::close(extra_pipe[1]);
    }

    // B02: Cancel Request A, and IMMEDIATELY (40ms << 1500ms) start Request B (`mock_ok`)!
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_cancel"}));
    std::thread::sleep(std::time::Duration::from_millis(40));

    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
    let sb = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(sb["ok"], true);
    let rid_b = sb["requestId"].as_u64().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(320));
    let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_stop"}));

    let mut b_completed = false;
    let tb = std::time::Instant::now();
    while tb.elapsed() < std::time::Duration::from_secs(3) {
        daemon.pump_voice_events();
        for ev in daemon.take_broadcast_events_for_test() {
            if ev["requestId"] == rid_b && ev["phase"] == "committed" {
                b_completed = true;
            }
        }
        if b_completed {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    assert!(b_completed, "B02: Request B must succeed on a fresh generation worker");
    let pid_b = daemon.voice.active_worker_pid();
    assert_ne!(pid_b, Some(pid_a), "B02: cancelling worker A must NEVER be reused by B");
    assert!(
        !std::path::Path::new(&format!("/proc/{pid_a}/stat")).exists(),
        "B02: wedged worker A (pid={pid_a}) MUST be deterministically SIGKILL+waitpid reaped, never escaping SIGKILL!"
    );

    // 3. [B04] Zero-zombie idle auto-exit verified directly via `/proc/<pid>/stat` WITHOUT calling `active_worker_pid()`!
    daemon.voice.shutdown_worker();
    daemon.voice.set_worker_fault_injection_for_test(None);
    daemon.voice.set_worker_idle_timeout_ms_for_test(120);
    let idle_pid = daemon
        .voice
        .spawn_idle_worker_for_test(&paths)
        .expect("spawn idle worker");
    assert!(std::path::Path::new(&format!("/proc/{idle_pid}/stat")).exists());

    // Do NOT call `active_worker_pid()` or any `VoiceEngine` method — poll `/proc/<idle_pid>/stat` directly!
    let t_z = std::time::Instant::now();
    let mut vanished_cleanly = false;
    while t_z.elapsed() < std::time::Duration::from_millis(1200) {
        let stat_path = format!("/proc/{idle_pid}/stat");
        match std::fs::read_to_string(&stat_path) {
            Err(_) => {
                vanished_cleanly = true;
                break;
            }
            Ok(stat_line) => {
                // If state is 'Z', wait briefly for kb-voice-ipc-rx reaper; it must disappear completely!
                let _ = stat_line;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(
        vanished_cleanly,
        "B04: idle-exited --voice-worker (pid={idle_pid}) left a zombie in /proc/{idle_pid}/stat!"
    );
    assert!(!daemon.voice.is_circuit_breaker_open(&paths));

    // 4. [B03] Two consecutive Prewarm crashes (hold >= 320ms then cancel!) MUST trip circuit breaker!
    daemon.voice.set_worker_idle_timeout_ms_for_test(30_000);
    for fault in ["prewarm_crash_sigkill", "prewarm_exit_nonzero"] {
        daemon
            .voice
            .set_worker_fault_injection_for_test(Some(fault.to_string()));
        let sp = daemon.handle_ipc_request(&serde_json::json!({
            "action": "voice_start",
            "source": "osk",
            "syntheticPcm": vec![1800i16; 16_000], // 1.0s synthetic buffer
        }));
        assert_eq!(sp["ok"], true);
        // Hold >= 360ms so delayed 300ms Prewarm dispatches and crashes inside `--voice-worker`, then cancel PTT!
        std::thread::sleep(std::time::Duration::from_millis(420));
        let _ = daemon.handle_ipc_request(&serde_json::json!({"action": "voice_cancel"}));
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
    assert!(
        daemon.voice.is_circuit_breaker_open(&paths),
        "B03: 2 consecutive Prewarm crashes within 60s MUST open circuit breaker!"
    );
    let blocked_after_prewarm_cb = daemon.handle_ipc_request(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(blocked_after_prewarm_cb["ok"], false);
    assert_eq!(blocked_after_prewarm_cb["errorCode"], VOICE_CIRCUIT_OPEN_CODE);

    // Bump bundle fingerprint -> lift circuit breaker -> verify 2 consecutive IDLE crashes also open circuit breaker!
    {
        let tok_path = bdir.join("paraformer/tokens.txt");
        let mut b = std::fs::read(&tok_path).unwrap();
        b.push(b'\n');
        std::fs::write(&tok_path, &b).unwrap();
    }
    assert!(!daemon.voice.is_circuit_breaker_open(&paths));
    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("idle_crash_nonzero".to_string()));
    for _ in 0..2 {
        let _ = daemon.voice.spawn_idle_worker_for_test(&paths);
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    assert!(
        daemon.voice.is_circuit_breaker_open(&paths),
        "B03: 2 consecutive idle abnormal worker exits within 60s MUST open circuit breaker!"
    );

    drop(daemon);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn test_b09_and_hardening_300ms_threshold_sweep_and_bert_scratch_release_cap() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::offline_voice::bert_clean::{
        BERT_SCRATCH_MAX_BYTES, BERT_SCRATCH_MAX_PACKED_ROWS, BertModel, BertScratch,
    };
    use crate::voice::{VOICE_MIN_DURATION_MS, VoiceEngine, VoiceInputContext, VoiceWorkerEvent};

    assert_eq!(VOICE_MIN_DURATION_MS, 300, "B09: minimum voice duration must be unified at 300ms");

    let root = make_isolated_test_root_matching_fs(None, "b09-300ms-and-10b");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);

    // 1. [B09] Sub-300ms boundary sweep: 159ms, 160ms, 224ms, 299ms MUST produce 0 worker spawns & 0 prewarms!
    let mut eng = VoiceEngine::new();
    eng.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
    for sub_ms in [159u64, 160, 224, 299] {
        let n_samples = (sub_ms as usize) * 16; // 2544, 2560, 3584, 4784 (< 4800)
        let res = eng.start_session(
            &paths,
            false,
            VoiceInputContext::Prose,
            Some(vec![1500i16; n_samples]),
        );
        assert_eq!(res["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(sub_ms.min(240)));
        let _ = eng.stop_session();
        std::thread::sleep(std::time::Duration::from_millis(120));
        let _ = eng.drain_events();
        assert_eq!(
            eng.worker_spawn_count(),
            0,
            "B09: {sub_ms}ms (< 300ms) release MUST spawn 0 --voice-worker processes!"
        );
        assert_eq!(
            eng.prewarm_dispatch_count(),
            0,
            "B09: {sub_ms}ms (< 300ms) release MUST trigger 0 ORT prewarms!"
        );
    }

    // Wait past 300ms timer window to verify zero delayed timers remain
    std::thread::sleep(std::time::Duration::from_millis(220));
    assert_eq!(eng.worker_spawn_count(), 0);

    // 2. [B09] >= 300ms boundary sweep: 300ms (4800 samples) and 320ms (5120 samples) MUST spawn/run worker cleanly!
    for valid_ms in [300u64, 320] {
        let n_samples = (valid_ms as usize) * 16; // 4800, 5120 (>= 4800)
        let res = eng.start_session(
            &paths,
            false,
            VoiceInputContext::Prose,
            Some(vec![1500i16; n_samples]),
        );
        assert_eq!(res["ok"], true);
        let rid = res["requestId"].as_u64().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(valid_ms + 30));
        let _ = eng.stop_session();

        let mut saw_completed = false;
        let t_w = std::time::Instant::now();
        while t_w.elapsed() < std::time::Duration::from_secs(3) {
            for ev in eng.drain_events() {
                if let VoiceWorkerEvent::Completed { request_id, text, .. } = ev
                    && request_id == rid
                {
                    assert!(text.contains("Steam Deck"));
                    saw_completed = true;
                }
            }
            if saw_completed {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        assert!(
            saw_completed,
            "B09: {valid_ms}ms (>= 300ms) MUST execute transcription via --voice-worker!"
        );
    }
    assert!(eng.worker_spawn_count() >= 1);
    drop(eng);

    // 3. [10b] BertScratch release-mode hard cap (<= 512 rows, <= 20 MiB) even on oversized direct public API inputs!
    {
        let punc_path = root.join("synth_punc_1l.aicb");
        std::fs::write(&punc_path, build_synthetic_aicb_v1_model_bytes(0, 0, 128, 5)).unwrap();
        let punc_model = BertModel::load(&punc_path).expect("load synthetic Punc model");

        let mut scratch = BertScratch::new();
        let w200: Vec<u16> = (0..200u16).map(|i| (i % 110) + 1).collect();
        let oversized_windows: [&[u16]; 6] = [&w200, &w200, &w200, &w200, &w200, &w200]; // 1200 > 512!
        let encoded_rows = punc_model.encode_packed_into(&oversized_windows, &mut scratch);
        assert_eq!(
            encoded_rows, BERT_SCRATCH_MAX_PACKED_ROWS,
            "10b: encode_packed_into must enforce hard 512-row ceiling in release & test builds"
        );
        assert!(scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES);

        // Multi-batch predict_punc_with_scratch on 700 tokens (> 512): punctuates all 699 body tokens within <= 20 MiB!
        let long_seq: Vec<u16> = (0..700u16).map(|i| (i % 110) + 1).collect();
        let punc_tags = punc_model.predict_punc_with_scratch(&long_seq, &mut scratch);
        assert_eq!(punc_tags.len(), 699);
        assert!(
            scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES,
            "10b: multi-batch predict_punc_with_scratch peak={} exceeds 20 MiB!",
            scratch.peak_allocated_bytes()
        );
    }

    let _ = std::fs::remove_dir_all(&root);
}


#[test]
fn test_round2_audit_b01_b02_b03_b09_and_bert_scratch_empty_windows() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::offline_voice::bert_clean::{
        BERT_SCRATCH_MAX_BYTES, BERT_SCRATCH_MAX_PACKED_ROWS, BertModel, BertScratch,
    };
    use crate::server::CoreDaemon;
    use crate::voice::{
        VOICE_CIRCUIT_OPEN_CODE, VOICE_DICTATION_DEFAULT_TIMEOUT_MS, VOICE_TEST_DEFAULT_TIMEOUT_MS,
        VOICE_TEST_TIMEOUT_CODE, VOICE_WORKER_TIMEOUT_CODE, VoiceEngine, VoiceInputContext,
    };
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    // 1. [B01] Verify default timeout constants: `VOICE_TEST_DEFAULT_TIMEOUT_MS == 12_000` (< Python 15s IPC timeout)
    //    and `VOICE_DICTATION_DEFAULT_TIMEOUT_MS == 30_000`!
    assert_eq!(
        VOICE_TEST_DEFAULT_TIMEOUT_MS, 12_000,
        "B01: voice_test default timeout must be 12_000ms (< 15_000ms Python IPC timeout)"
    );
    assert_eq!(VOICE_DICTATION_DEFAULT_TIMEOUT_MS, 30_000);

    let root = make_isolated_test_root_matching_fs(None, "round2-audit-closures");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": { "enabled": true, "mode": "local" }
        }))
        .unwrap(),
    )
    .unwrap();

    // 2. [B09] Full 16,000-sample (1.0s >> 4800 samples!) synthetic buffer stopped at 224ms and 290ms (< 300ms):
    //    MUST record `released_at` atomically on `stop_session()` and enforce `wall_press_duration >= 300ms`,
    //    producing 0 worker spawns and 0 prewarms!
    {
        let mut eng = VoiceEngine::new();
        eng.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
        for hold_ms in [224u64, 290u64] {
            let s = eng.start_session(
                &paths,
                false,
                VoiceInputContext::Prose,
                Some(vec![1800i16; 16_000]), // 16,000 samples = 1.0s!
            );
            assert_eq!(s["ok"], true);
            std::thread::sleep(std::time::Duration::from_millis(hold_ms));
            let stop_res = eng.stop_session();
            assert_eq!(stop_res["ok"], true);
            std::thread::sleep(std::time::Duration::from_millis(140));
            let _ = eng.drain_events();
            assert_eq!(
                eng.worker_spawn_count(),
                0,
                "B09: 16,000-sample stream stopped at {hold_ms}ms (< 300ms wall press) MUST spawn 0 workers!"
            );
            assert_eq!(
                eng.prewarm_dispatch_count(),
                0,
                "B09: 16,000-sample stream stopped at {hold_ms}ms (< 300ms wall press) MUST dispatch 0 prewarms!"
            );
        }
    }

    // 3. [Hardening ②] BertScratch pre-allocation clamp on 10,000,000 empty windows & > 512 MLM masks:
    //    MUST clamp BEFORE reserving `offsets`/`q` and keep `allocated_bytes() <= 20 MiB`!
    {
        let mlm_path = root.join("synth_mlm_empty_cap.aicb");
        std::fs::write(&mlm_path, build_synthetic_aicb_v1_model_bytes(1, 1, 128, 128)).unwrap();
        let mlm_model = BertModel::load(&mlm_path).expect("load synthetic MLM model");
        let mut scratch = BertScratch::new();

        // 2,000,000 empty windows: without pre-reserve clamp, `offsets` alone would allocate > 16 MB (or 10M -> 80 MB > 20 MiB!)
        let empty_slice: &[u16] = &[];
        let huge_empty_windows: Vec<&[u16]> = vec![empty_slice; 3_000_000]; // 3M * 8B = 24 MB if unclamped!
        let rows0 = mlm_model.encode_packed_into(&huge_empty_windows, &mut scratch);
        assert_eq!(rows0, 0);
        assert!(
            scratch.offsets.capacity() <= BERT_SCRATCH_MAX_PACKED_ROWS + 16,
            "Hardening ②: scratch.offsets capacity={} must be clamped before reserve!",
            scratch.offsets.capacity()
        );
        assert!(
            scratch.allocated_bytes() <= BERT_SCRATCH_MAX_BYTES,
            "Hardening ②: empty-window flood allocated {} > 20 MiB!",
            scratch.allocated_bytes()
        );

        // Oversized MLM `total_masks` (900 mask positions > 512 in a single job): must clamp <= 512 before resizing `scratch.q`!
        let seq64: Vec<u16> = (0..64u16).map(|i| (i % 100) + 1).collect();
        let masks_900: Vec<usize> = (0..900usize).map(|i| i % 64).collect();
        let cands_900: Vec<Vec<u16>> = vec![vec![1, 2, 3]; 900];
        let jobs = vec![(seq64, masks_900, cands_900)];
        let mlm_scores = mlm_model.score_masked_batch_with_scratch(&jobs, &mut scratch);
        assert_eq!(mlm_scores.len(), 1);
        assert_eq!(mlm_scores[0].len(), BERT_SCRATCH_MAX_PACKED_ROWS);
        assert!(
            scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES,
            "Hardening ②: oversized MLM mask batch peak={} > 20 MiB!",
            scratch.peak_allocated_bytes()
        );
    }

    // 4. [B03] Already-crashed worker replaced via `ensure_worker` -> `graceful_shutdown` MUST NOT be
    //    exempted as `CleanShutdown`! Two crashed workers replaced sequentially MUST trip circuit breaker!
    {
        let daemon = CoreDaemon::new(paths.clone(), true);
        daemon
            .voice
            .set_worker_fault_injection_for_test(Some("idle_crash_nonzero".to_string()));
        let pid1 = daemon.voice.spawn_idle_worker_for_test(&paths).expect("spawn crash #1");
        std::thread::sleep(std::time::Duration::from_millis(80));
        // Even calling `shutdown_worker()` (which calls `graceful_shutdown()`) on an already-exited crash child
        // MUST NOT erase its non-zero exit code!
        daemon.voice.shutdown_worker();
        assert!(!std::path::Path::new(&format!("/proc/{pid1}/stat")).exists());

        let pid2 = daemon.voice.spawn_idle_worker_for_test(&paths).expect("spawn crash #2");
        std::thread::sleep(std::time::Duration::from_millis(80));
        daemon.voice.shutdown_worker();
        assert!(!std::path::Path::new(&format!("/proc/{pid2}/stat")).exists());

        assert!(
            daemon.voice.is_circuit_breaker_open(&paths),
            "B03: graceful_shutdown() on already-crashed workers MUST NOT exempt them as CleanShutdown!"
        );
    }

    // Bump bundle fingerprint so circuit breaker resets cleanly for B01 & B02 live IPC tests
    {
        let tok_path = paths.bundles_dir().join("voice-zh-offline/paraformer/tokens.txt");
        let mut b = std::fs::read(&tok_path).unwrap();
        b.push(b'\n');
        std::fs::write(&tok_path, &b).unwrap();
    }

    // 5. [B01 + B02] Live `run_event_loop` test covering:
    //    (a) Repeated `voice_cancel` x6 on a wedged dictation spawns AT MOST 1 cancel monitor thread (`cancel_monitor_spawn_count == 1`);
    //    (b) Uncanceled wedged dictation holding `serial_lock` does NOT block `voice_test` forever: `voice_test`'s bounded lock wait
    //        times out, SIGKILL+reaps the wedged worker, counts toward circuit breaker, and writes response directly off main loop;
    //    (c) Concurrent 2nd `voice_test` while 1st `voice_test` is in flight fast-rejects (`busy: true, status: 429`) without blocking main loop!
    let sock_path = paths.ibus_socket_file();
    let listener = CoreDaemon::bind_ipc_socket(&sock_path, true).expect("bind_ipc_socket");
    let mut daemon = CoreDaemon::new(paths.clone(), true);
    let _py_id = daemon.attach_mock_pinyin_engine_for_test();
    daemon
        .voice
        .set_worker_fault_injection_for_test(Some("hang_on_cancel".to_string()));
    daemon.voice.set_voice_test_timeout_ms_for_test(650);
    daemon.voice.set_dictation_timeout_ms_for_test(1_200);

    let loop_handle = std::thread::spawn(move || {
        daemon.run_event_loop(listener);
        daemon
    });

    let send_ipc = |req: &serde_json::Value| -> serde_json::Value {
        let mut s = UnixStream::connect(&sock_path).expect("connect ipc");
        s.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        let mut line = serde_json::to_vec(req).unwrap();
        line.push(b'\n');
        s.write_all(&line).unwrap();
        let mut r = BufReader::new(s);
        let mut out = String::new();
        r.read_line(&mut out).unwrap();
        serde_json::from_str(out.trim()).expect("valid json ipc reply")
    };

    assert_eq!(send_ipc(&serde_json::json!({"action": "ping"}))["ok"], true);

    // (a) Start dictation #1 (`hang_on_cancel`), hold >= 320ms, stop so it enters wedged transcribe,
    //     then spam `voice_cancel` 6 times within 1.5s -> verify idempotent single monitor thread!
    let d1 = send_ipc(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(d1["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(330));
    let _ = send_ipc(&serde_json::json!({"action": "voice_stop"}));
    std::thread::sleep(std::time::Duration::from_millis(80));
    for _ in 0..6 {
        let cr = send_ipc(&serde_json::json!({"action": "voice_cancel"}));
        assert_eq!(cr["ok"], true);
    }

    // Wait for the 1.5s grace monitor to SIGKILL & reap dictation #1 (user cancel does NOT trip circuit breaker)
    std::thread::sleep(std::time::Duration::from_millis(1_650));

    // (b) Start dictation #2 (`hang_on_cancel`, UNCANCELED, dictation_timeout=1200ms) so it holds `serial_lock`!
    let d2 = send_ipc(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(d2["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(330));
    let _ = send_ipc(&serde_json::json!({"action": "voice_stop"}));
    std::thread::sleep(std::time::Duration::from_millis(80));

    // While dictation #2 is wedged inside `OrtRun` holding `serial_lock`, launch `voice_test` #1 (timeout=650ms)
    // AND simultaneously launch a duplicate `voice_test` #2!
    let mut vt1 = UnixStream::connect(&sock_path).unwrap();
    vt1.set_read_timeout(Some(std::time::Duration::from_secs(4))).unwrap();
    vt1.write_all(b"{\"action\":\"voice_test\"}\n").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));

    // Duplicate concurrent `voice_test` #2 MUST immediately return `busy: true` (`status: 429`)!
    let vt_dup = send_ipc(&serde_json::json!({"action": "voice_test"}));
    assert_eq!(vt_dup["ok"], false);
    assert_eq!(vt_dup["busy"], true, "B02: concurrent voice_test must be bounded & fast-rejected: {vt_dup}");
    assert_eq!(vt_dup["status"], 429);

    // Main loop `ping` stays < 80ms throughout!
    let t_ping = std::time::Instant::now();
    assert_eq!(send_ipc(&serde_json::json!({"action": "ping"}))["ok"], true);
    assert!(t_ping.elapsed().as_millis() < 80);

    // `voice_test` #1 MUST NOT hang forever on `serial_lock`: at ~650ms it force-SIGKILLs the wedged worker
    // and writes structured `VOICE_TEST_TIMEOUT` directly from the background thread!
    let mut vt1_line = String::new();
    BufReader::new(vt1).read_line(&mut vt1_line).unwrap();
    let vt1_json: serde_json::Value = serde_json::from_str(vt1_line.trim()).unwrap();
    assert_eq!(vt1_json["ok"], false, "vt1_json={vt1_json}");
    assert_eq!(vt1_json["timedOut"], true);
    assert_eq!(vt1_json["errorCode"], VOICE_TEST_TIMEOUT_CODE);

    // Verify a standalone wedged dictation ALSO hits its own `VOICE_WORKER_TIMEOUT` (`dictation_timeout_ms`)
    // and trips the 2nd strike of the circuit breaker!
    let d3 = send_ipc(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(d3["ok"], true);
    std::thread::sleep(std::time::Duration::from_millis(330));
    let _ = send_ipc(&serde_json::json!({"action": "voice_stop"}));
    std::thread::sleep(std::time::Duration::from_millis(1_450));

    // Next start must now report `VOICE_WORKER_CIRCUIT_OPEN`!
    let d4 = send_ipc(&serde_json::json!({
        "action": "voice_start",
        "source": "osk",
        "syntheticPcm": vec![1800i16; 5600],
    }));
    assert_eq!(
        d4["ok"], false,
        "B01+B03: voice_test lock-wait timeout + dictation hard timeout must trip 2-strike circuit breaker: {d4}"
    );
    assert_eq!(d4["errorCode"], VOICE_CIRCUIT_OPEN_CODE);
    let _ = VOICE_WORKER_TIMEOUT_CODE;

    assert_eq!(send_ipc(&serde_json::json!({"action": "shutdown"}))["ok"], true);
    let finished_daemon = loop_handle.join().expect("join daemon");
    assert_eq!(
        finished_daemon.voice.cancel_monitor_spawn_count_for_test(),
        1,
        "B02: 6 repeated voice_cancel calls for the same request MUST spawn exactly 1 cancel monitor thread!"
    );
    drop(finished_daemon);
    let _ = std::fs::remove_dir_all(&root);
}


#[test]
fn test_astra_final_review_bert_scratch_513_live_mic_prewarm_gen_timeout_and_crash_before_cancel() {
    let _fork_port_guard = TEST_SUBPROCESS_PORT_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    use crate::offline_voice::bert_clean::{
        BERT_SCRATCH_MAX_BYTES, BERT_SCRATCH_MAX_PACKED_ROWS, BertModel, BertScratch,
    };
    use crate::voice::{VoiceEngine, VoiceInputContext};
    use std::sync::atomic::Ordering;

    let root = make_isolated_test_root_matching_fs(None, "astra-final-voice-closures");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, root.join("_home"), root.clone());
    populate_mock_or_real_offline_bundle(&paths, None);
    std::fs::write(
        paths.state_file(),
        serde_json::to_vec_pretty(&serde_json::json!({
            "enabled": true,
            "voice": { "enabled": true, "mode": "local" }
        }))
        .unwrap(),
    )
    .unwrap();

    // [A.1] BertScratch > 512 non-empty windows (513 non-empty windows) AND mixed empty/non-empty > 512 windows!
    {
        let mlm_path = root.join("synth_mlm_513_oob.aicb");
        std::fs::write(&mlm_path, build_synthetic_aicb_v1_model_bytes(1, 1, 128, 128)).unwrap();
        let mlm_model = BertModel::load(&mlm_path).expect("load synthetic MLM model");
        let mut scratch = BertScratch::new();

        // Case 1: 513 non-empty 1-token windows -> must clamp cleanly to 512 rows with ZERO OOB panic!
        let one_tok_windows: Vec<[u16; 1]> = (0..513usize).map(|i| [((i % 110) + 1) as u16]).collect();
        let refs_513: Vec<&[u16]> = one_tok_windows.iter().map(|w| &w[..]).collect();
        let rows_513 = mlm_model.encode_packed_into(&refs_513, &mut scratch);
        assert_eq!(rows_513, BERT_SCRATCH_MAX_PACKED_ROWS);
        assert_eq!(scratch.offsets.len(), BERT_SCRATCH_MAX_PACKED_ROWS + 1);
        assert_eq!(scratch.row_bounds.len(), BERT_SCRATCH_MAX_PACKED_ROWS);
        let (ref_h_512, ref_offs_512) = mlm_model.encode_packed_unbuffered_reference(&refs_513[..512]);
        assert_eq!(ref_offs_512, scratch.offsets);
        for (idx, (&r, &s)) in ref_h_512.iter().zip(scratch.hidden.iter()).enumerate() {
            assert_eq!(r.to_bits(), s.to_bits(), "513-window clamped output mismatch at {idx}");
        }
        assert!(scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES);

        // Case 2: Mixed empty + non-empty > 512 windows (900 total windows, first 512 have 200 non-empty rows)
        let empty_w: &[u16] = &[];
        let w1: [u16; 1] = [19];
        let w2: [u16; 2] = [31, 47];
        let mut mixed_900: Vec<&[u16]> = Vec::with_capacity(900);
        for _ in 0..200 {
            mixed_900.push(empty_w);
        }
        for _ in 0..200 {
            mixed_900.push(&w1[..]);
        }
        for _ in 0..300 {
            mixed_900.push(empty_w);
        }
        for _ in 0..200 {
            mixed_900.push(&w2[..]);
        }
        assert_eq!(mixed_900.len(), 900);
        let rows_mixed = mlm_model.encode_packed_into(&mixed_900, &mut scratch);
        assert_eq!(rows_mixed, 200);
        let (ref_h_mix, ref_offs_mix) = mlm_model.encode_packed_unbuffered_reference(&mixed_900[..512]);
        assert_eq!(ref_offs_mix, scratch.offsets);
        for (idx, (&r, &s)) in ref_h_mix.iter().zip(scratch.hidden.iter()).enumerate() {
            assert_eq!(r.to_bits(), s.to_bits(), "mixed >512 window output mismatch at {idx}");
        }
        assert!(scratch.peak_allocated_bytes() <= BERT_SCRATCH_MAX_BYTES);
    }

    // [A.2] Live microphone (`synthetic_pcm == None`) unified `>= 4,800` sample prewarm threshold!
    {
        let mut eng = VoiceEngine::new();
        eng.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));

        // (a) Live mic delivers only 4,608 samples (< 4,800) by 340ms (>= 300ms wall clock!), then user stops/cancels
        //     -> MUST trigger 0 prewarms and 0 worker spawns!
        eng.set_live_mic_simulator_for_test(|stop_f, cancel_f, feed| {
            feed(&vec![1200i16; 4608]);
            while !stop_f.load(Ordering::Acquire) && !cancel_f.load(Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        });
        let s_short_samples = eng.start_session(&paths, false, VoiceInputContext::Prose, None);
        assert_eq!(s_short_samples["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(345));
        assert_eq!(
            eng.prewarm_dispatch_count(),
            0,
            "A.2: live mic with 4,608 < 4,800 samples at 345ms MUST NOT dispatch prewarm early!"
        );
        let _ = eng.stop_session();
        std::thread::sleep(std::time::Duration::from_millis(80));
        let _ = eng.drain_events();
        assert_eq!(eng.prewarm_dispatch_count(), 0);
        assert_eq!(eng.worker_spawn_count(), 0);

        // (b) Live mic has 4,608 samples at 320ms (0 prewarms yet), then delivers 512 more samples (5,120 >= 4,800)
        //     while user continues holding PTT -> prewarm thread waits in 10ms steps and dispatches once >= 4,800!
        let allow_final_chunk = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let allow_clone = std::sync::Arc::clone(&allow_final_chunk);
        eng.set_live_mic_simulator_for_test(move |stop_f, cancel_f, feed| {
            feed(&vec![1200i16; 4608]);
            while !stop_f.load(Ordering::Acquire) && !cancel_f.load(Ordering::Acquire) {
                if allow_clone.swap(false, Ordering::AcqRel) {
                    feed(&vec![1200i16; 512]);
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        });
        let s_delayed = eng.start_session(&paths, false, VoiceInputContext::Prose, None);
        assert_eq!(s_delayed["ok"], true);
        std::thread::sleep(std::time::Duration::from_millis(325));
        assert_eq!(eng.prewarm_dispatch_count(), 0);
        allow_final_chunk.store(true, Ordering::Release);
        let t_pw = std::time::Instant::now();
        while eng.prewarm_dispatch_count() == 0 && t_pw.elapsed() < std::time::Duration::from_millis(250) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(
            eng.prewarm_dispatch_count(),
            1,
            "A.2: live mic reaching 5,120 >= 4,800 samples after 300ms MUST trigger delayed prewarm!"
        );
        let _ = eng.cancel_session();
        std::thread::sleep(std::time::Duration::from_millis(80));
        eng.shutdown_worker();
    }

    // [A.3] Generation-bound & owner-token-bound serial timeout preemption never kills successor worker!
    {
        let eng = VoiceEngine::new();
        eng.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));
        eng.verify_generation_bound_serial_timeout_handoff_for_test(&paths)
            .expect("A.3 generation-bound serial timeout handoff verification");
    }

    // [A.4] Pre-existing abnormal worker termination BEFORE user cancel MUST NOT be masked
    //       by `UserCancelGraceTimeout` or `UserCancelSupersede`!
    {
        let eng = VoiceEngine::new();
        eng.set_worker_fault_injection_for_test(Some("mock_ok".to_string()));

        // Strike 1: Worker dies of fatal signal (SIGTERM; non-coredumping for instant test completion)
        //           BEFORE `force_sigkill_and_reap(UserCancelGraceTimeout)` runs!
        eng.simulate_crash_before_user_cancel_for_test(&paths, libc::SIGTERM, false)
            .expect("simulate pre-cancel crash strike 1");
        assert!(
            !eng.is_circuit_breaker_open(&paths),
            "1st pre-cancel crash records strike 1 without tripping 2-strike circuit breaker yet"
        );

        // Strike 2: Worker dies of external SIGKILL BEFORE `force_sigkill_and_reap(UserCancelSupersede)` runs
        //           -> `try_wait()` detects pre-existing abnormal death and trips 2-strike circuit breaker!
        eng.simulate_crash_before_user_cancel_for_test(&paths, libc::SIGKILL, true)
            .expect("simulate pre-cancel crash strike 2");
        assert!(
            eng.is_circuit_breaker_open(&paths),
            "A.4: Worker crashes occurring BEFORE UserCancelGraceTimeout/UserCancelSupersede MUST count toward circuit breaker!"
        );
    }

    let _ = std::fs::remove_dir_all(&root);
}


#[test]
fn test_styled_osk_30_candidate_window_global_selection_and_pua_keysyms() {
    use crate::engine_state::{
        KEY_0, KEY_6, KEY_9, KEY_KB_IME_EXPAND_OFF, KEY_KB_IME_EXPAND_ON, KEY_KB_LUT_SELECT_BASE,
        KEY_PAGE_DOWN, KEY_PAGE_UP, MOD_MOD1_MASK, MOD_RELEASE_MASK, PinyinEngineInstance,
        resolve_osk_lookup_page_size,
    };
    use crate::rime_ffi::{
        RimeApi, RimeBool, RimeCandidate, RimeCandidateListIterator, RimeCommit, RimeContext,
        RimeLibrary, RimeSessionId, RimeStatus, STEAM_OSK_PAGE_SIZE, STEAM_OSK_STYLED_PAGE_SIZE,
    };
    use std::ffi::{CStr, CString, c_char, c_int, c_void};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    // 1. Verify 1:1 style-aware page size mirroring isPureNativeStockConfig
    assert_eq!(resolve_osk_lookup_page_size(json!({}).as_object().unwrap()), STEAM_OSK_PAGE_SIZE);
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": {
                "enabled": true,
                "floating": false,
                "themeId": "native-compat",
                "wallpaperId": "",
                "keyRadiusPx": 0,
                "keyGapPx": 3,
                "backdropBlurPx": 0,
                "bgOpacity": 1.0,
                "keyOpacity": 1.0
            }
        }).as_object().unwrap()),
        STEAM_OSK_PAGE_SIZE
    );
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": { "enabled": false, "floating": true, "themeId": "kb-slate-glass" }
        }).as_object().unwrap()),
        STEAM_OSK_PAGE_SIZE
    );
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": { "themeId": "kb-slate-glass" }
        }).as_object().unwrap()),
        STEAM_OSK_STYLED_PAGE_SIZE
    );
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": { "floating": true }
        }).as_object().unwrap()),
        STEAM_OSK_STYLED_PAGE_SIZE
    );
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": { "keyRadiusPx": 8 }
        }).as_object().unwrap()),
        STEAM_OSK_STYLED_PAGE_SIZE
    );
    assert_eq!(
        resolve_osk_lookup_page_size(json!({
            "appearance": { "bgOpacity": 0.85 }
        }).as_object().unwrap()),
        STEAM_OSK_STYLED_PAGE_SIZE
    );

    // 2. Mock librime C API with compiled 5-per-page RimeContext menu + 45 total candidates via iterator
    struct MockRimeState {
        composing: bool,
        input: CString,
        preedit: CString,
        candidates: Vec<(CString, CString)>,
        page_no: usize,
        committed: Option<CString>,
        partial_mode: bool,
        last_selected_global: Option<usize>,
    }

    static MOCK_RIME: Mutex<Option<MockRimeState>> = Mutex::new(None);
    static ITER_OPEN_COUNT: AtomicUsize = AtomicUsize::new(0);
    static ITER_END_COUNT: AtomicUsize = AtomicUsize::new(0);
    struct SendCands(Vec<RimeCandidate>);
    unsafe impl Send for SendCands {}
    static LAST_CTX_CANDS: Mutex<SendCands> = Mutex::new(SendCands(Vec::new()));

    fn reset_mock_rime(n_cands: usize, partial_mode: bool) {
        let mut cands = Vec::with_capacity(n_cands);
        for i in 0..n_cands {
            cands.push((
                CString::new(format!("词{i:02}")).unwrap(),
                CString::new(format!("c{i}")).unwrap(),
            ));
        }
        *MOCK_RIME.lock().unwrap() = Some(MockRimeState {
            composing: false,
            input: CString::new("").unwrap(),
            preedit: CString::new("").unwrap(),
            candidates: cands,
            page_no: 0,
            committed: None,
            partial_mode,
            last_selected_global: None,
        });
    }

    unsafe extern "C" fn mock_create_session() -> RimeSessionId {
        1
    }
    unsafe extern "C" fn mock_find_session(sid: RimeSessionId) -> RimeBool {
        if sid == 1 { 1 } else { 0 }
    }
    unsafe extern "C" fn mock_select_schema(_sid: RimeSessionId, _sc: *const c_char) -> RimeBool {
        1
    }
    unsafe extern "C" fn mock_set_input(_sid: RimeSessionId, code: *const c_char) -> RimeBool {
        let s = unsafe { CStr::from_ptr(code) }.to_string_lossy().into_owned();
        let mut g = MOCK_RIME.lock().unwrap();
        if let Some(st) = g.as_mut() {
            st.composing = !s.is_empty();
            st.page_no = 0;
            st.preedit = CString::new(s.clone()).unwrap();
            st.input = CString::new(s).unwrap();
            return 1;
        }
        0
    }
    unsafe extern "C" fn mock_get_input(_sid: RimeSessionId) -> *const c_char {
        let g = MOCK_RIME.lock().unwrap();
        g.as_ref().map(|st| st.input.as_ptr()).unwrap_or(std::ptr::null())
    }
    unsafe extern "C" fn mock_process_key(_sid: RimeSessionId, keyval: c_int, _mask: c_int) -> RimeBool {
        if (b'a' as i32..=b'z' as i32).contains(&keyval) {
            let mut g = MOCK_RIME.lock().unwrap();
            if let Some(st) = g.as_mut() {
                let mut cur = st.input.to_string_lossy().into_owned();
                cur.push(char::from_u32(keyval as u32).unwrap());
                st.composing = true;
                st.page_no = 0;
                st.preedit = CString::new(cur.clone()).unwrap();
                st.input = CString::new(cur).unwrap();
                return 1;
            }
        }
        0
    }
    unsafe extern "C" fn mock_clear_composition(_sid: RimeSessionId) {
        let mut g = MOCK_RIME.lock().unwrap();
        if let Some(st) = g.as_mut() {
            st.composing = false;
            st.page_no = 0;
            st.input = CString::new("").unwrap();
            st.preedit = CString::new("").unwrap();
        }
    }
    unsafe extern "C" fn mock_get_status(_sid: RimeSessionId, out: *mut RimeStatus) -> RimeBool {
        let g = MOCK_RIME.lock().unwrap();
        if let Some(st) = g.as_ref() {
            unsafe {
                (*out).is_composing = if st.composing { 1 } else { 0 };
            }
            return 1;
        }
        0
    }
    unsafe extern "C" fn mock_free_status(_out: *mut RimeStatus) -> RimeBool {
        1
    }
    unsafe extern "C" fn mock_get_commit(_sid: RimeSessionId, out: *mut RimeCommit) -> RimeBool {
        let g = MOCK_RIME.lock().unwrap();
        if let Some(st) = g.as_ref()
            && let Some(c) = st.committed.as_ref()
        {
            unsafe {
                (*out).text = c.as_ptr();
            }
            return 1;
        }
        0
    }
    unsafe extern "C" fn mock_free_commit(_out: *mut RimeCommit) -> RimeBool {
        let mut g = MOCK_RIME.lock().unwrap();
        if let Some(st) = g.as_mut() {
            st.committed = None;
        }
        1
    }
    unsafe extern "C" fn mock_get_context(_sid: RimeSessionId, out: *mut RimeContext) -> RimeBool {
        let g = MOCK_RIME.lock().unwrap();
        let Some(st) = g.as_ref() else { return 0 };
        unsafe {
            if !st.composing {
                (*out).composition.length = 0;
                (*out).menu.num_candidates = 0;
                return 1;
            }
            (*out).composition.length = st.preedit.as_bytes().len() as c_int;
            (*out).composition.preedit = st.preedit.as_ptr();
            (*out).menu.page_size = 5; // Compiled default.yaml still has menu/page_size: 5!
            (*out).menu.page_no = st.page_no as c_int;
            let start = st.page_no * 5;
            let end = (start + 5).min(st.candidates.len());
            let mut slice_vec = LAST_CTX_CANDS.lock().unwrap();
            slice_vec.0.clear();
            for (t, c) in &st.candidates[start..end] {
                slice_vec.0.push(RimeCandidate {
                    text: t.as_ptr(),
                    comment: c.as_ptr(),
                    reserved: std::ptr::null_mut(),
                });
            }
            (*out).menu.num_candidates = slice_vec.0.len() as c_int;
            (*out).menu.candidates = slice_vec.0.as_ptr();
            (*out).menu.is_last_page = if end >= st.candidates.len() { 1 } else { 0 };
            (*out).menu.highlighted_candidate_index = 0;
        }
        1
    }
    unsafe extern "C" fn mock_free_context(_out: *mut RimeContext) -> RimeBool {
        1
    }
    unsafe extern "C" fn mock_change_page(_sid: RimeSessionId, backward: RimeBool) -> RimeBool {
        let mut g = MOCK_RIME.lock().unwrap();
        let Some(st) = g.as_mut() else { return 0 };
        if backward != 0 {
            if st.page_no == 0 {
                return 0;
            }
            st.page_no -= 1;
        } else {
            if (st.page_no + 1) * 5 >= st.candidates.len() {
                return 0;
            }
            st.page_no += 1;
        }
        1
    }
    unsafe extern "C" fn mock_select_candidate(_sid: RimeSessionId, idx: usize) -> RimeBool {
        let mut g = MOCK_RIME.lock().unwrap();
        let Some(st) = g.as_mut() else { return 0 };
        if !st.composing || idx >= st.candidates.len() {
            return 0;
        }
        st.last_selected_global = Some(idx);
        if st.partial_mode {
            // Simulate partial multi-syllable selection (input stays "nihaoshijie", preedit updates!)
            st.partial_mode = false;
            let chosen = st.candidates[idx].0.to_string_lossy().into_owned();
            st.preedit = CString::new(format!("{chosen}shi jie")).unwrap();
            return 1;
        }
        st.committed = Some(st.candidates[idx].0.clone());
        st.composing = false;
        st.input = CString::new("").unwrap();
        st.preedit = CString::new("").unwrap();
        1
    }
    unsafe extern "C" fn mock_cand_begin(_sid: RimeSessionId, it_raw: *mut c_void) -> RimeBool {
        unsafe { mock_cand_from_index(_sid, it_raw, 0) }
    }
    unsafe extern "C" fn mock_cand_from_index(
        _sid: RimeSessionId,
        it_raw: *mut c_void,
        index: c_int,
    ) -> RimeBool {
        let g = MOCK_RIME.lock().unwrap();
        let Some(st) = g.as_ref() else { return 0 };
        if !st.composing || index < 0 {
            return 0;
        }
        ITER_OPEN_COUNT.fetch_add(1, Ordering::SeqCst);
        let next_pos = Box::new(index as usize);
        let it = unsafe { &mut *it_raw.cast::<RimeCandidateListIterator>() };
        it.ptr = Box::into_raw(next_pos).cast::<c_void>();
        it.index = index - 1;
        1
    }
    unsafe extern "C" fn mock_cand_next(it_raw: *mut c_void) -> RimeBool {
        let it = unsafe { &mut *it_raw.cast::<RimeCandidateListIterator>() };
        if it.ptr.is_null() {
            return 0;
        }
        let pos_ref = unsafe { &mut *it.ptr.cast::<usize>() };
        let g = MOCK_RIME.lock().unwrap();
        let Some(st) = g.as_ref() else { return 0 };
        if *pos_ref >= st.candidates.len() {
            return 0;
        }
        let cur = *pos_ref;
        *pos_ref += 1;
        it.index = cur as c_int;
        it.candidate = RimeCandidate {
            text: st.candidates[cur].0.as_ptr(),
            comment: st.candidates[cur].1.as_ptr(),
            reserved: std::ptr::null_mut(),
        };
        1
    }
    unsafe extern "C" fn mock_cand_end(it_raw: *mut c_void) {
        let it = unsafe { &mut *it_raw.cast::<RimeCandidateListIterator>() };
        if !it.ptr.is_null() {
            let _ = unsafe { Box::from_raw(it.ptr.cast::<usize>()) };
            it.ptr = std::ptr::null_mut();
            ITER_END_COUNT.fetch_add(1, Ordering::SeqCst);
        }
    }

    static API_WITH_FROM_INDEX: RimeApi = RimeApi {
        data_size: 0,
        setup: None,
        set_notification_handler: None,
        initialize: None,
        finalize: None,
        start_maintenance: None,
        is_maintenance_mode: None,
        join_maintenance_thread: None,
        deployer_initialize: None,
        prebuild: None,
        deploy: None,
        deploy_schema: None,
        deploy_config_file: None,
        sync_user_data: None,
        create_session: Some(mock_create_session),
        find_session: Some(mock_find_session),
        destroy_session: None,
        cleanup_stale_sessions: None,
        cleanup_all_sessions: None,
        process_key: Some(mock_process_key),
        commit_composition: None,
        clear_composition: Some(mock_clear_composition),
        get_commit: Some(mock_get_commit),
        free_commit: Some(mock_free_commit),
        get_context: Some(mock_get_context),
        free_context: Some(mock_free_context),
        get_status: Some(mock_get_status),
        free_status: Some(mock_free_status),
        set_option: None,
        get_option: None,
        set_property: None,
        get_property: None,
        get_schema_list: None,
        free_schema_list: None,
        get_current_schema: None,
        select_schema: Some(mock_select_schema),
        schema_open: None,
        config_open: None,
        config_close: None,
        config_get_bool: None,
        config_get_int: None,
        config_get_double: None,
        config_get_string: None,
        config_get_cstring: None,
        config_update_signature: None,
        config_begin_map: None,
        config_next: None,
        config_end: None,
        simulate_key_sequence: None,
        register_module: None,
        find_module: None,
        run_task: None,
        get_shared_data_dir: None,
        get_user_data_dir: None,
        get_sync_dir: None,
        get_user_id: None,
        get_user_data_sync_dir: None,
        config_init: None,
        config_load_string: None,
        config_set_bool: None,
        config_set_int: None,
        config_set_double: None,
        config_set_string: None,
        config_get_item: None,
        config_set_item: None,
        config_clear: None,
        config_create_list: None,
        config_create_map: None,
        config_list_size: None,
        config_begin_list: None,
        get_input: Some(mock_get_input),
        get_caret_pos: None,
        select_candidate: Some(mock_select_candidate),
        get_version: None,
        set_caret_pos: None,
        select_candidate_on_current_page: None,
        candidate_list_begin: Some(mock_cand_begin),
        candidate_list_next: Some(mock_cand_next),
        candidate_list_end: Some(mock_cand_end),
        user_config_open: None,
        candidate_list_from_index: Some(mock_cand_from_index),
        get_prebuilt_data_dir: None,
        get_staging_dir: None,
        commit_proto: None,
        context_proto: None,
        status_proto: None,
        get_state_label: None,
        delete_candidate: None,
        delete_candidate_on_current_page: None,
        get_state_label_abbreviated: None,
        set_input: Some(mock_set_input),
        get_shared_data_dir_s: None,
        get_user_data_dir_s: None,
        get_prebuilt_data_dir_s: None,
        get_staging_dir_s: None,
        get_sync_dir_s: None,
        highlight_candidate: None,
        highlight_candidate_on_current_page: None,
        change_page: Some(mock_change_page),
    };

    static API_BEGIN_FALLBACK: RimeApi = RimeApi {
        candidate_list_from_index: None,
        ..API_WITH_FROM_INDEX
    };

    ITER_OPEN_COUNT.store(0, Ordering::SeqCst);
    ITER_END_COUNT.store(0, Ordering::SeqCst);
    reset_mock_rime(45, false);

    // Verify fallback candidate_list_begin + skip also frees iterator via candidate_list_end
    {
        let fallback_lib = RimeLibrary::from_static_api_for_test(&API_BEGIN_FALLBACK);
        let _ = fallback_lib.set_input(1, "shi");
        let sub = fallback_lib.list_candidates_from(1, 12, 5);
        assert_eq!(sub.len(), 5);
        assert_eq!(sub[0].text, "词12");
        assert_eq!(sub[4].text, "词16");
        assert_eq!(
            ITER_OPEN_COUNT.load(Ordering::SeqCst),
            ITER_END_COUNT.load(Ordering::SeqCst)
        );
    }

    let td = make_temp_dir("osk-30-cands");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, td.join("_home"), td.clone());
    let _ = fs::create_dir_all(&paths.data_dir);
    let rec = AsyncTraceRecorder::new();

    // Start in styled appearance (floating=true, themeId="kb-slate-glass") -> 30 candidates/page
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_string(&json!({
            "enabled": true,
            "activeSchema": "rime_ice",
            "appearance": {
                "enabled": true,
                "floating": true,
                "themeId": "kb-slate-glass",
                "keyRadiusPx": 10
            }
        }))
        .unwrap()
        .as_bytes(),
        0o600,
    )
    .unwrap();

    reset_mock_rime(45, false);
    let mut rime_opt = Some(RimeLibrary::from_static_api_for_test(&API_WITH_FROM_INDEX));
    let mut probe_sid: RimeSessionId = 1;
    let mut py_eng = PinyinEngineInstance::new(1, "/org/freedesktop/IBus/Engine/1".into(), "rime_ice", 0);
    let mut acts = Vec::new();

    // Scheme A Step 1: Collapsed styled OSK starts at page_size = 5 (NOT 30!), even when max_styled_page_size == 30!
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        b's' as u32,
        31,
        0,
        &mut acts
    ));
    assert_eq!(py_eng.max_styled_page_size, 30);
    assert!(!py_eng.ime_expanded);
    assert_eq!(py_eng.effective_page_size(), 5);
    let extract_lut = |actions: &[UiAction]| -> (u32, u32, Vec<String>, bool) {
        actions
            .iter()
            .rev()
            .find_map(|a| match a {
                UiAction::UpdateLookupTable {
                    page_size,
                    cursor_pos,
                    entries,
                    visible,
                } => Some((*page_size, *cursor_pos, entries.clone(), *visible)),
                _ => None,
            })
            .expect("expected UpdateLookupTable")
    };
    let lut_c0 = extract_lut(&acts);
    assert_eq!(lut_c0.0, 5);
    assert_eq!(lut_c0.1, 0);
    assert_eq!(lut_c0.2, vec!["词00", "词01", "词02", "词03", "词04"]);
    assert!(lut_c0.3);

    // R1 (PageDown) in collapsed mode advances 0..4 -> 5..9 -> 10..14 with zero skipped words!
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_PAGE_DOWN,
        0,
        0,
        &mut acts
    ));
    assert_eq!(py_eng.window_offset, 5);
    let lut_c1 = extract_lut(&acts);
    assert_eq!(lut_c1.0, 5);
    assert_eq!(lut_c1.1, 5);
    assert_eq!(&lut_c1.2[5..10], &["词05", "词06", "词07", "词08", "词09"]);

    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_PAGE_DOWN,
        0,
        0,
        &mut acts
    ));
    assert_eq!(py_eng.window_offset, 10);
    let lut_c2 = extract_lut(&acts);
    assert_eq!(lut_c2.0, 5);
    assert_eq!(lut_c2.1, 10);
    assert_eq!(&lut_c2.2[10..15], &["词10", "词11", "词12", "词13", "词14"]);

    // L1 (PageUp) returns from 10..14 -> 5..9, and Spacebar on page 2 commits candidate #5 ("词05")!
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_PAGE_UP,
        0,
        0,
        &mut acts
    ));
    assert_eq!(py_eng.window_offset, 5);
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_SPACE,
        65,
        0,
        &mut acts
    ));
    assert!(acts.contains(&UiAction::CommitText("词05".into())));
    assert_eq!(py_eng.window_offset, 0);
    assert!(!py_eng.ime_expanded);

    // Scheme A Step 2: Expanding at window_offset = 0 emits 30 candidates [0..29]; release event is a safe no-op
    reset_mock_rime(45, false);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b's' as u32, 31, 0, &mut acts);
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_IME_EXPAND_ON,
        0,
        0,
        &mut acts
    ));
    assert!(py_eng.ime_expanded);
    assert_eq!(py_eng.effective_page_size(), 30);
    let lut_e0 = extract_lut(&acts);
    assert_eq!(lut_e0.0, 30);
    assert_eq!(lut_e0.1, 0);
    assert_eq!(lut_e0.2.len(), 30);
    assert_eq!(lut_e0.2[0], "词00");
    assert_eq!(lut_e0.2[29], "词29");

    // Key-release on KEY_KB_IME_EXPAND_OFF must return true without collapsing
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_IME_EXPAND_OFF,
        0,
        MOD_RELEASE_MASK,
        &mut acts
    ));
    assert!(py_eng.ime_expanded);
    assert!(acts.is_empty());

    // Page down while expanded -> window_offset = 30, emits remaining 15 candidates at indices 30..45 (cursor_pos = 30)
    acts.clear();
    py_eng.on_page_down(&paths, &rec, rime_opt.as_ref(), &mut probe_sid, &mut acts);
    assert_eq!(py_eng.window_offset, 30);
    let lut_e1 = extract_lut(&acts);
    assert_eq!(lut_e1.0, 30);
    assert_eq!(lut_e1.1, 30);
    assert_eq!(lut_e1.2.len(), 45);
    assert_eq!(lut_e1.2[30], "词30");
    assert_eq!(lut_e1.2[44], "词44");

    // Select slot 12 on expanded page 1 via private PUA keysym (even with MOD_MOD1_MASK!) -> commits global index 42 ("词42") and resets!
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_LUT_SELECT_BASE + 12,
        0,
        MOD_MOD1_MASK,
        &mut acts
    ));
    assert!(acts.contains(&UiAction::CommitText("词42".into())));
    assert_eq!(py_eng.window_offset, 0);
    assert!(!py_eng.ime_expanded);

    // Scheme A Step 3: Arbitrary window_offset preservation across 5 <-> 30 tier transitions!
    // Tap 's', R1 once in collapsed mode (window_offset = 5), then EXPAND -> [5..34] with cursor_pos = 30!
    reset_mock_rime(45, false);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b's' as u32, 31, 0, &mut acts);
    py_eng.on_page_down(&paths, &rec, rime_opt.as_ref(), &mut probe_sid, &mut acts);
    assert_eq!(py_eng.window_offset, 5);
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_IME_EXPAND_ON,
        0,
        0,
        &mut acts
    ));
    assert!(py_eng.ime_expanded);
    assert_eq!(py_eng.window_offset, 5);
    let lut_e_at_5 = extract_lut(&acts);
    assert_eq!(lut_e_at_5.0, 30);
    assert_eq!(lut_e_at_5.1, 30, "synthetic_page_no=1 -> cursor_pos=30 so SteamUI shows '<' button when window_offset=5");
    assert_eq!(lut_e_at_5.2.len(), 60);
    assert_eq!(lut_e_at_5.2[30], "词05");
    assert_eq!(lut_e_at_5.2[59], "词34");

    // Collapsing via KEY_KB_IME_EXPAND_OFF returns to page_size = 5 while preserving window_offset = 5!
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_IME_EXPAND_OFF,
        0,
        0,
        &mut acts
    ));
    assert!(!py_eng.ime_expanded);
    assert_eq!(py_eng.window_offset, 5);
    let lut_c_at_5 = extract_lut(&acts);
    assert_eq!(lut_c_at_5.0, 5);
    assert_eq!(lut_c_at_5.1, 5);
    assert_eq!(&lut_c_at_5.2[5..10], &["词05", "词06", "词07", "词08", "词09"]);

    // Re-expand at window_offset = 5 and select slot = 14 -> selects candidate 5 + 14 = #19 ("词19") and resets!
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts);
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_LUT_SELECT_BASE + 14,
        0,
        0,
        &mut acts
    ));
    assert!(acts.contains(&UiAction::CommitText("词19".into())));
    assert!(!py_eng.ime_expanded);
    assert_eq!(py_eng.window_offset, 0);

    // Verify SteamUI M() native keycode 7..11 ('6'..'9' -> slots 5..8, '0' -> slot 9) while expanded vs physical '6' (keycode 15)
    reset_mock_rime(45, false);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b's' as u32, 31, 0, &mut acts);
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts);
    acts.clear();
    // Physical '6' (X11 keycode 15) must NOT trigger slot 5 selection
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_6, 15, 0, &mut acts);
    assert!(!acts.contains(&UiAction::CommitText("词05".into())));
    // OSK M() slot 9 ('0' with keycode 11) MUST select slot 9 ("词09")
    acts.clear();
    assert!(py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_0, 11, 0, &mut acts));
    assert!(acts.contains(&UiAction::CommitText("词09".into())));
    // OSK M() slot 8 ('9' with keycode 10) MUST select slot 8 ("词08")
    reset_mock_rime(45, false);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b's' as u32, 31, 0, &mut acts);
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts);
    acts.clear();
    assert!(py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_9, 10, 0, &mut acts));
    assert!(acts.contains(&UiAction::CommitText("词08".into())));

    // Verify partial multi-syllable selection while expanded at window_offset = 5 resets BOTH ime_expanded and window_offset!
    reset_mock_rime(45, true);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b'n' as u32, 49, 0, &mut acts);
    py_eng.on_page_down(&paths, &rec, rime_opt.as_ref(), &mut probe_sid, &mut acts);
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts);
    assert_eq!(py_eng.window_offset, 5);
    assert!(py_eng.ime_expanded);
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_LUT_SELECT_BASE + 2,
        0,
        0,
        &mut acts
    ));
    assert_eq!(py_eng.window_offset, 0);
    assert!(!py_eng.ime_expanded);
    assert!(!acts.iter().any(|a| matches!(a, UiAction::CommitText(_))));

    // Verify swipe override_page0 + Rime deduplicated stream across collapsed 5-word paging AND expanded 30-word sheet!
    reset_mock_rime(45, false);
    acts.clear();
    let reranked = PinyinRerankResult {
        best_pinyin: "wo'men".into(),
        override_page0: vec!["词03".into(), "women".into(), "外词".into()],
        candidates: vec!["词03".into(), "women".into(), "外词".into()],
        word_skeletons: HashMap::new(),
    };
    let shown = py_eng.apply_pinyin_swipe(
        &paths,
        &rec,
        rime_opt.as_ref().unwrap(),
        &mut probe_sid,
        &reranked,
        &mut acts,
    );
    assert_eq!(shown, vec!["词03", "women", "外词", "词00", "词01"]);

    // R1 in collapsed mode after swipe seamlessly shows deduplicated stream[5..10] ("词03" skipped as duplicate!)
    acts.clear();
    py_eng.on_page_down(&paths, &rec, rime_opt.as_ref(), &mut probe_sid, &mut acts);
    let lut_sw_p1 = extract_lut(&acts);
    assert_eq!(&lut_sw_p1.2[5..10], &["词02", "词04", "词05", "词06", "词07"]);
    py_eng.on_page_up(&paths, &rec, rime_opt.as_ref(), &mut probe_sid, &mut acts);
    assert_eq!(py_eng.window_offset, 0);

    // Expanding at window_offset = 0 shows all 30 merged candidates, and selecting slot 6 ("词04") selects Rime global index 4!
    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_IME_EXPAND_ON,
        0,
        0,
        &mut acts
    ));
    let lut_sw_exp = extract_lut(&acts);
    assert_eq!(lut_sw_exp.2.len(), 30);
    assert_eq!(lut_sw_exp.2[0], "词03");
    assert_eq!(lut_sw_exp.2[1], "women");
    assert_eq!(lut_sw_exp.2[2], "外词");
    assert_eq!(lut_sw_exp.2[3], "词00");
    assert_eq!(lut_sw_exp.2[4], "词01");
    assert_eq!(lut_sw_exp.2[5], "词02");
    assert_eq!(lut_sw_exp.2[6], "词04");
    assert_eq!(lut_sw_exp.2[29], "词27");

    acts.clear();
    assert!(py_eng.on_process_key_event(
        &paths,
        &rec,
        &mut rime_opt,
        &mut probe_sid,
        KEY_KB_LUT_SELECT_BASE + 6,
        0,
        0,
        &mut acts
    ));
    assert!(acts.contains(&UiAction::CommitText("词04".into())));
    assert_eq!(
        MOCK_RIME.lock().unwrap().as_ref().unwrap().last_selected_global,
        Some(4)
    );

    // Hot-switching state.json back to pure native stock clamps max_styled_page_size = 5 and rejects KEY_KB_IME_EXPAND_ON!
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_string(&json!({
            "enabled": true,
            "activeSchema": "rime_ice",
            "appearance": {
                "enabled": true,
                "floating": false,
                "themeId": "native-compat"
            }
        }))
        .unwrap()
        .as_bytes(),
        0o600,
    )
    .unwrap();
    reset_mock_rime(45, false);
    acts.clear();
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, b's' as u32, 31, 0, &mut acts);
    assert_eq!(py_eng.max_styled_page_size, 5);
    assert_eq!(py_eng.effective_page_size(), 5);
    let _ = py_eng.on_process_key_event(&paths, &rec, &mut rime_opt, &mut probe_sid, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts);
    assert!(!py_eng.ime_expanded);
    assert_eq!(py_eng.effective_page_size(), 5);

    // 3. EnglishEngineInstance Scheme A dual-tier 5/30 paging, Spacebar on page 2, and offset-preserving expansion
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_string(&json!({
            "enabled": true,
            "appearance": { "enabled": true, "themeId": "kb-slate-glass", "floating": true }
        }))
        .unwrap()
        .as_bytes(),
        0o600,
    )
    .unwrap();
    let mut en_eng = EnglishEngineInstance::new(2, "/org/freedesktop/IBus/Engine/2".into());
    let en_words: Vec<String> = (0..35).map(|i| format!("word{i:02}")).collect();
    acts.clear();
    let _ = en_eng.apply_english_swipe(&paths, &rec, &en_words, &mut acts);
    assert_eq!(en_eng.max_styled_page_size, 30);
    assert_eq!(en_eng.effective_page_size(), 5);
    let en_lut0 = extract_lut(&acts);
    assert_eq!(en_lut0.0, 5);
    assert_eq!(en_lut0.2, vec!["word00", "word01", "word02", "word03", "word04"]);

    // R1 to page 2 (window_offset = 5), then Spacebar commits "word05 "!
    acts.clear();
    assert!(en_eng.on_process_key_event(&paths, &rec, KEY_PAGE_DOWN, 0, 0, &mut acts));
    assert_eq!(en_eng.session.window_offset, 5);
    acts.clear();
    assert!(en_eng.on_process_key_event(&paths, &rec, KEY_SPACE, 65, 0, &mut acts));
    assert!(acts.contains(&UiAction::CommitText("word05 ".into())));
    assert_eq!(en_eng.session.window_offset, 0);

    // New swipe -> R1 to window_offset = 5 -> Expand -> [5..34] -> select slot 17 -> commits "word22" and resets!
    let _ = en_eng.apply_english_swipe(&paths, &rec, &en_words, &mut acts);
    let _ = en_eng.on_process_key_event(&paths, &rec, KEY_PAGE_DOWN, 0, 0, &mut acts);
    acts.clear();
    assert!(en_eng.on_process_key_event(&paths, &rec, KEY_KB_IME_EXPAND_ON, 0, 0, &mut acts));
    assert!(en_eng.ime_expanded);
    assert_eq!(en_eng.session.page_size, 30);
    let en_lut_exp = extract_lut(&acts);
    assert_eq!(en_lut_exp.0, 30);
    assert_eq!(en_lut_exp.1, 30);
    assert_eq!(en_lut_exp.2[30], "word05");
    assert_eq!(en_lut_exp.2[59], "word34");

    acts.clear();
    assert!(en_eng.on_process_key_event(
        &paths,
        &rec,
        KEY_KB_LUT_SELECT_BASE + 17,
        0,
        0,
        &mut acts
    ));
    assert!(acts.contains(&UiAction::CommitText("word22".into())));
    assert!(!en_eng.ime_expanded);
    assert_eq!(en_eng.session.window_offset, 0);
    assert_eq!(en_eng.effective_page_size(), 5);

    // 4. Real librime.so ABI & 60+ candidate live verification with self-contained 65-word schema (menu/page_size: 5)
    let sys_so = std::path::Path::new("/usr/lib/librime.so");
    if sys_so.is_file() {
        let rime_shared = td.join("real_rime_shared");
        let rime_user = td.join("real_rime_user");
        let _ = fs::create_dir_all(&rime_shared);
        let _ = fs::create_dir_all(&rime_user);
        fs::write(
            rime_shared.join("default.yaml"),
            "config_version: '1.0'\nschema_list:\n  - schema: kb_test\nmenu:\n  page_size: 5\n",
        )
        .unwrap();
        fs::write(
            rime_shared.join("kb_test.schema.yaml"),
            concat!(
                "schema:\n  schema_id: kb_test\n  name: KBTest\n  version: '1.0'\n",
                "engine:\n  processors:\n    - speller\n    - selector\n    - navigator\n    - express_editor\n",
                "  segmentors:\n    - abc_segmentor\n  translators:\n    - script_translator\n",
                "speller:\n  alphabet: zyxwvutsrqponmlkjihgfedcba\n  delimiter: \" '\"\n",
                "translator:\n  dictionary: kb_test\n"
            ),
        )
        .unwrap();
        let mut dict_body = String::from("---\nname: kb_test\nversion: '1.0'\nsort: by_weight\n...\n");
        for i in 0..65 {
            dict_body.push_str(&format!("实测词{i:02}\tshi\t{}\n", 1000 - i));
        }
        fs::write(rime_shared.join("kb_test.dict.yaml"), dict_body).unwrap();

        let mut real_lib = RimeLibrary::open(sys_so).expect("dlopen real /usr/lib/librime.so");
        real_lib.initialize(&rime_shared, &rime_user, "rime.kb-dropdown-test");
        unsafe {
            if let Some(maint) = (*real_lib.api_ptr_for_test()).start_maintenance {
                let _ = maint(1);
            }
            if let Some(join_m) = (*real_lib.api_ptr_for_test()).join_maintenance_thread {
                join_m();
            }
        }
        let sid = real_lib.create_session(Some("kb_test"));
        assert_ne!(sid, 0);
        assert!(real_lib.set_input(sid, "shi"));
        let snap5 = real_lib.get_context_snapshot(sid);
        assert!(snap5.is_composing);
        assert_eq!(snap5.candidates.len(), 5, "compiled menu/page_size is 5");
        let win65 = real_lib.list_candidates_from(sid, 0, 65);
        assert_eq!(win65.len(), 65, "read-only candidate_list_from_index yields 65 real candidates despite menu/page_size: 5");
        assert_eq!(win65[0].text, "实测词00");
        assert_eq!(win65[18].text, "实测词18");
        assert_eq!(win65[59].text, "实测词59");
        assert!(real_lib.select_candidate_global(sid, 18));
        assert_eq!(real_lib.poll_commit(sid).as_deref(), Some("实测词18"));
        real_lib.destroy_session(sid);
    }

    // Verify ZERO leaked RimeCandidateListIterator instances across the entire test!
    assert_eq!(
        ITER_OPEN_COUNT.load(Ordering::SeqCst),
        ITER_END_COUNT.load(Ordering::SeqCst),
        "Every opened RimeCandidateListIterator must be closed via candidate_list_end"
    );

    let _ = fs::remove_dir_all(&td);
}


#[test]
fn test_swipe_ptrie_lazy_on_demand_and_auto_purged_when_disabled() {
    let td = make_temp_dir("ptrie-lazy-purge");
    let paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, td.join("_home"), td.clone());
    fs::create_dir_all(paths.cache_dir()).unwrap();

    // 1) Rime enabled, swipeEnabled = false -> reload_state MUST NOT compile pinyin-ptrie-v5.bin or rime-embedded-en-v1.json
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec(&json!({
            "enabled": true,
            "swipeEnabled": false,
            "activeSchema": "rime_ice"
        }))
        .unwrap()
        .as_slice(),
        0o600,
    )
    .unwrap();
    let mut daemon = CoreDaemon::new(paths.clone(), false);
    let r_off = daemon.handle_ipc_request(&json!({"action": "reload_state"}));
    assert_eq!(r_off.get("mandarinSynced").and_then(Value::as_bool), Some(false));
    assert!(!paths.ptrie_cache_file().exists(), "PTrie cache must stay 0 B while swipeEnabled is false");
    assert!(!paths.embedded_en_cache_file().exists(), "Embedded EN cache must stay 0 B while swipeEnabled is false");

    // 2) Turning swipeEnabled = true -> reload_state builds & mmaps PTrie on demand
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec(&json!({
            "enabled": true,
            "swipeEnabled": true,
            "activeSchema": "rime_ice"
        }))
        .unwrap()
        .as_slice(),
        0o600,
    )
    .unwrap();
    let r_on = daemon.handle_ipc_request(&json!({"action": "reload_state"}));
    assert_eq!(r_on.get("mandarinSynced").and_then(Value::as_bool), Some(true));
    assert!(paths.ptrie_cache_file().is_file(), "PTrie cache must build on demand when swipeEnabled becomes true");
    assert!(daemon.swipe.is_known_phrase("ni'hao"));

    // 3) Turning swipeEnabled = false -> reload_state immediately munmaps & deletes PTrie + embedded EN cache!
    atomic_write_bytes(
        &paths.state_file(),
        serde_json::to_vec(&json!({
            "enabled": true,
            "swipeEnabled": false,
            "activeSchema": "rime_ice"
        }))
        .unwrap()
        .as_slice(),
        0o600,
    )
    .unwrap();
    let r_off2 = daemon.handle_ipc_request(&json!({"action": "reload_state"}));
    assert_eq!(r_off2.get("mandarinSynced").and_then(Value::as_bool), Some(false));
    assert!(!daemon.swipe.is_known_phrase("ni'hao"), "In-memory PTrie mmap must be dropped when swipeEnabled turns off");
    assert!(!paths.ptrie_cache_file().exists(), "pinyin-ptrie-v5.bin must be unlinked automatically when swipeEnabled turns off");
    assert!(!paths.embedded_en_cache_file().exists(), "rime-embedded-en-v1.json must be unlinked automatically when swipeEnabled turns off");
}
