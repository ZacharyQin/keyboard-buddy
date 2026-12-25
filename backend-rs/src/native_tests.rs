use crate::engine_state::{EnglishSwipeSession, KEY_1, KEY_BACKSPACE, KEY_SPACE, EnglishEngineInstance};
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
    assert_eq!(VERSION, "0.1.0");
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
    let paths = KBPaths::resolve(Some(&td));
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
    let paths = KBPaths::resolve(Some(&td));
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
    let paths = KBPaths::resolve(Some(&td));
    let mut daemon = CoreDaemon::new(paths, false);
    let pong = daemon.handle_ipc_request(&json!({"action": "ping"}));
    assert_eq!(pong["ok"], json!(true));
    assert_eq!(pong["backend"], json!("rust"));
    let _ = fs::remove_dir_all(&td);
}
