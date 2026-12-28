use std::time::Instant;
use crate::diagnostics::{DaemonLiveSnapshot, DiagnosticShareManager};
use crate::engine_state::{EnglishEngineInstance, PinyinEngineInstance, UiAction};
use crate::updater::{LoopbackHandoffServer, start_loopback_handoff};
use crate::lan_input::{LanInputEngine, LanInputWorkerEvent};
use crate::ibus_dbus::{
    ENGINE_INTROSPECT_XML, FACTORY_INTROSPECT_XML, IBUS_CONFIG_IFACE, IBUS_ENGINE_IFACE,
    IBUS_FACTORY_IFACE, IBUS_FACTORY_PATH, IBUS_SERVICE_IFACE, build_ui_signal, connect_ibus_channel,
    extract_content_type_tuple, resolve_ibus_address,
};
use crate::paths::{KBPaths, PROTOCOL_VERSION, VERSION, current_binary_identity, load_state};
use crate::rime_ffi::{
    RimeLibrary, RimeSessionId, merge_bilingual_pinyin_candidates, rerank_pinyin_paths_with_rime,
};
use crate::swipe::SwipeEngine;
use crate::trace_recorder::{
    AsyncTraceRecorder, clear_recorded_traces, get_trace_recording_stats,
};
use crate::trigger::NeptuneTriggerMonitor;
use crate::voice::{ResolvedVoiceConfig, VoiceEngine, VoiceInputContext, VoiceWorkerEvent, clear_dev_voice_recordings, get_dev_voice_recording_stats, test_voice_endpoint_http};
use dbus::arg::messageitem::MessageItem;
use dbus::channel::{Channel, default_reply};
use dbus::strings::Path as DbusPath;
use dbus::{Message, MessageType};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum FocusedKind {
    None,
    Pinyin(u32),
    English(u32),
}

pub struct CoreDaemon {
    pub paths: KBPaths,
    pub ibus_mode: bool,
    pub rime: Option<RimeLibrary>,
    pub probe_sid: RimeSessionId,
    pub active_schema: String,
    rime_state_stamp: Option<(i64, i64)>,
    pub swipe: SwipeEngine,
    pub recorder: AsyncTraceRecorder,
    pub trigger: NeptuneTriggerMonitor,
    pub voice: VoiceEngine,
    pub lan_input: LanInputEngine,
    pub diag_share: Arc<DiagnosticShareManager>,
    updater_handoff: Option<LoopbackHandoffServer>,
    pinyin_engines: Vec<PinyinEngineInstance>,
    english_engines: Vec<EnglishEngineInstance>,
    focused: FocusedKind,
    next_engine_id: u32,
    dbus_chan: Option<Channel>,
    subscribers: Vec<UnixStream>,
    pub should_quit: bool,
}

impl CoreDaemon {
    pub fn new(paths: KBPaths, ibus_mode: bool) -> Self {
        Self::new_with_channel(paths, ibus_mode, None)
    }

    pub fn new_with_channel(paths: KBPaths, ibus_mode: bool, dbus_chan: Option<Channel>) -> Self {
        let init_state = load_state(&paths);
        let active_schema = init_state
            .get("activeSchema")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("rime_ice")
            .to_string();
        let enabled = init_state.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let soft_pull = init_state
            .get("appearance")
            .and_then(Value::as_object)
            .and_then(|a| a.get("trackpadTriggerSoftPullPct"))
            .and_then(Value::as_i64)
            .unwrap_or(35) as i32;

        let mut rime: Option<RimeLibrary> = None;
        let mut probe_sid: RimeSessionId = 0;
        if (enabled || !ibus_mode)
            && paths.librime_so().is_file()
            && paths.rime_user_dir().join("build/default.yaml").is_file()
            && let Ok(mut lib) = RimeLibrary::open(&paths.librime_so())
        {
            lib.initialize(&paths.shared_data_dir(), &paths.rime_user_dir(), "rime.keyboard-buddy");
            probe_sid = lib.create_session(Some(&active_schema));
            if probe_sid != 0 {
                lib.set_simplified(probe_sid, true);
            }
            rime = Some(lib);
        }

        let mut swipe = SwipeEngine::new();
        let _ = swipe.ensure_neural_weights(&paths);

        Self {
            paths,
            ibus_mode,
            rime,
            probe_sid,
            active_schema,
            rime_state_stamp: None,
            swipe,
            recorder: AsyncTraceRecorder::new(),
            trigger: NeptuneTriggerMonitor::new(soft_pull),
            voice: VoiceEngine::new(),
            lan_input: LanInputEngine::new(),
            diag_share: Arc::new(DiagnosticShareManager::new()),
            updater_handoff: None,
            pinyin_engines: Vec::new(),
            english_engines: Vec::new(),
            focused: FocusedKind::None,
            next_engine_id: 1,
            dbus_chan,
            subscribers: Vec::new(),
            should_quit: false,
        }
    }

    pub fn ensure_rime_ready(&mut self) -> bool {
        let cfg = load_state(&self.paths);
        let want_enabled = cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let sc = cfg
            .get("activeSchema")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("rime_ice")
            .to_string();
        if !self.paths.librime_so().is_file()
            || !self.paths.rime_user_dir().join("build/default.yaml").is_file()
        {
            self.probe_sid = 0;
            self.active_schema.clear();
            self.rime_state_stamp = None;
            if let Some(mut lib) = self.rime.take() {
                lib.finalize();
            }
            return false;
        }
        let stamp = fs::metadata(self.paths.state_file())
            .map(|m| (m.mtime(), m.mtime_nsec()))
            .unwrap_or((-1, -1));
        if self.rime.is_none()
            && let Ok(mut lib) = RimeLibrary::open(&self.paths.librime_so())
        {
            lib.initialize(
                &self.paths.shared_data_dir(),
                &self.paths.rime_user_dir(),
                "rime.keyboard-buddy",
            );
            self.probe_sid = lib.create_session(Some(&sc));
            if self.probe_sid != 0 {
                let _ = lib.select_schema(self.probe_sid, &sc);
                lib.set_simplified(self.probe_sid, true);
                self.active_schema = lib.current_schema(self.probe_sid);
            } else {
                self.active_schema.clear();
            }
            self.rime = Some(lib);
        }
        if let Some(lib) = self.rime.as_ref() {
            self.probe_sid = lib.ensure_session(self.probe_sid, Some(&sc));
            if self.probe_sid == 0 {
                self.active_schema.clear();
                return false;
            }
            let mut cur = lib.current_schema(self.probe_sid);
            if cur != sc || self.rime_state_stamp != Some(stamp) {
                let _ = lib.select_schema(self.probe_sid, &sc);
                lib.set_simplified(self.probe_sid, true);
                cur = lib.current_schema(self.probe_sid);
            }
            self.active_schema = cur.clone();
            self.rime_state_stamp = Some(stamp);
            if !want_enabled {
                return !cur.is_empty();
            }
            !cur.is_empty() && cur == sc
        } else {
            false
        }
    }

    pub fn attach_ibus(&mut self, claim_bus_name: bool) -> Result<(), String> {
        let addr = resolve_ibus_address(&self.paths)
            .ok_or_else(|| "Unable to locate running ibus-daemon address".to_string())?;
        let chan = connect_ibus_channel(&addr, claim_bus_name)?;
        self.dbus_chan = Some(chan);
        Ok(())
    }

    /// Zero-I/O, zero-syscall in-memory snapshot for diagnostic collection without ever
    /// self-connecting to `ibus.sock` or blocking the input event loop.
    pub fn capture_live_snapshot(&self) -> DaemonLiveSnapshot {
        let focused_str = match self.focused {
            FocusedKind::Pinyin(id) if self.pinyin_engines.iter().any(|e| e.id == id) => "pinyin",
            FocusedKind::English(id) if self.english_engines.iter().any(|e| e.id == id) => "en",
            _ => "none",
        };
        let py_idx = self.active_pinyin_idx();
        let py_enabled = py_idx.map(|i| self.pinyin_engines[i].enabled_flag).unwrap_or(false);
        let schema = py_idx
            .map(|i| self.pinyin_engines[i].schema_id.clone())
            .unwrap_or_else(|| self.active_schema.clone());
        let (bin_size, bin_fp) = current_binary_identity();
        DaemonLiveSnapshot {
            reachable: true,
            source: "in_process",
            version: VERSION.to_string(),
            protocol_version: PROTOCOL_VERSION,
            binary_size: bin_size,
            build_fingerprint: bin_fp.to_string(),
            ibus_mode: self.ibus_mode,
            ibus_connected: self.dbus_chan.is_some(),
            enabled: py_enabled || !self.english_engines.is_empty(),
            schema,
            focused_engine: focused_str.to_string(),
            english_engine_active: !self.english_engines.is_empty(),
            encoder: self.swipe.encoder_name_in_memory().to_string(),
            trigger_open: self.trigger.is_open(),
        }
    }

    fn emit_ui_actions(&self, engine_path: &str, actions: &[UiAction]) {
        let Some(chan) = self.dbus_chan.as_ref() else { return };
        for act in actions {
            if let Some(sig) = build_ui_signal(engine_path, act) {
                let _ = chan.send(sig);
            }
        }
        chan.flush();
    }

    fn broadcast_event_json(&mut self, payload: &Value) {
        if self.subscribers.is_empty() {
            return;
        }
        if let Ok(mut bytes) = serde_json::to_vec(payload) {
            bytes.push(b'\n');
            self.subscribers.retain_mut(|stream| stream.write_all(&bytes).is_ok());
        }
    }

    fn try_commit_focused_ibus_text(&mut self, text: &str) -> bool {
        if self.dbus_chan.is_none() || text.is_empty() {
            return false;
        }
        match self.focused {
            FocusedKind::Pinyin(id) => {
                if let Some(idx) = self.pinyin_engines.iter().position(|e| e.id == id) {
                    let mut acts = Vec::new();
                    if let Some(lib) = self.rime.as_ref() {
                        let sid = self.pinyin_engines[idx].ensure_session(lib, &mut self.probe_sid);
                        lib.clear_composition(sid);
                    }
                    self.pinyin_engines[idx].clear_swipe_flags();
                    self.pinyin_engines[idx].last_swipe_committed_ascii = false;
                    crate::engine_state::hide_all_actions(&mut acts);
                    acts.push(UiAction::CommitText(text.to_string()));
                    let ep = self.pinyin_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                    return true;
                }
                false
            }
            FocusedKind::English(id) => {
                if let Some(idx) = self.english_engines.iter().position(|e| e.id == id) {
                    let mut acts = Vec::new();
                    self.english_engines[idx].session.reset();
                    crate::engine_state::hide_all_actions(&mut acts);
                    acts.push(UiAction::CommitText(text.to_string()));
                    let ep = self.english_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                    return true;
                }
                false
            }
            FocusedKind::None => false,
        }
    }

    fn run_offline_self_test_streaming(
        paths: &KBPaths,
        para_slot: &crate::offline_voice::ParaPrewarmSlot,
        on_telemetry: &mut dyn FnMut(Value),
    ) -> Value {
        if !crate::voice::is_offline_voice_bundle_ready(paths) {
            return json!({
                "ok": false,
                "status": 0,
                "latencyMs": 0,
                "message": "本地离线语音工作流尚未下载安装",
                "models": [],
            });
        }
        let bdir = crate::voice::offline_voice_bundle_dir(paths);
        let mut synth = vec![0i16; 6400];
        for (i, slot) in synth.iter_mut().enumerate() {
            let ph = (i as f32) * 0.095;
            *slot = ((ph.sin() * 0.6 + (ph * 2.1).cos() * 0.4) * 3200.0) as i16;
        }
        let t0 = std::time::Instant::now();
        match crate::offline_voice::execute_offline_5stage_pipeline(
            &bdir,
            para_slot,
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

    pub fn pump_voice_events(&mut self) {
        let events = self.voice.drain_events();
        for ev in events {
            match ev {
                VoiceWorkerEvent::Listening {
                    session_id,
                    level,
                    bands,
                    duration_ms,
                } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    self.broadcast_event_json(&json!({
                        "event": "voice_state",
                        "phase": "listening",
                        "sessionId": session_id,
                        "stageOnly": stage_only,
                        "level": (level * 1000.0).round() / 1000.0,
                        "bands": bands.map(|b| (b * 1000.0).round() / 1000.0),
                        "durationMs": duration_ms,
                    }));
                }
                VoiceWorkerEvent::Transcribing {
                    session_id,
                    duration_ms,
                } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    self.broadcast_event_json(&json!({
                        "event": "voice_state",
                        "phase": "transcribing",
                        "sessionId": session_id,
                        "stageOnly": stage_only,
                        "durationMs": duration_ms,
                    }));
                }
                VoiceWorkerEvent::OfflineTelemetry {
                    session_id,
                    pipeline,
                } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    self.broadcast_event_json(&json!({
                        "event": "voice_state",
                        "phase": "transcribing",
                        "sessionId": session_id,
                        "stageOnly": stage_only,
                        "telemetryOnly": true,
                        "offlinePipeline": pipeline,
                    }));
                }
                VoiceWorkerEvent::Completed {
                    session_id,
                    text,
                    latency_ms,
                    offline_pipeline,
                } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        let mut payload = json!({
                            "event": "voice_state",
                            "phase": "idle",
                            "sessionId": session_id,
                            "stageOnly": stage_only,
                            "text": "",
                            "committedViaIbus": false,
                            "latencyMs": latency_ms,
                        });
                        if let Some(op) = offline_pipeline {
                            payload["offlinePipeline"] = op;
                        }
                        self.broadcast_event_json(&payload);
                    } else {
                        let via_ibus = if stage_only {
                            false
                        } else {
                            self.try_commit_focused_ibus_text(trimmed)
                        };
                        let mut payload = json!({
                            "event": "voice_state",
                            "phase": "committed",
                            "sessionId": session_id,
                            "stageOnly": stage_only,
                            "text": trimmed,
                            "committedViaIbus": via_ibus,
                            "latencyMs": latency_ms,
                        });
                        if let Some(op) = offline_pipeline {
                            payload["offlinePipeline"] = op;
                        }
                        self.broadcast_event_json(&payload);
                    }
                }
                VoiceWorkerEvent::Error { session_id, error } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    self.broadcast_event_json(&json!({
                        "event": "voice_state",
                        "phase": "error",
                        "sessionId": session_id,
                        "stageOnly": stage_only,
                        "error": error,
                    }));
                }
                VoiceWorkerEvent::Idle {
                    session_id,
                    offline_pipeline,
                } => {
                    let stage_only = self.voice.is_stage_session(session_id);
                    let mut payload = json!({
                        "event": "voice_state",
                        "phase": "idle",
                        "sessionId": session_id,
                        "stageOnly": stage_only,
                    });
                    if let Some(op) = offline_pipeline {
                        payload["offlinePipeline"] = op;
                    }
                    self.broadcast_event_json(&payload);
                }
            }
        }
    }

    pub fn pump_lan_input_events(&mut self) {
        let events = self.lan_input.drain_events();
        for ev in events {
            match ev {
                LanInputWorkerEvent::PeerState {
                    session_id: _,
                    peer_connected: _,
                } => {
                    let status = self.lan_input.status();
                    self.broadcast_event_json(&json!({
                        "event": "lan_input_state",
                        "state": status,
                    }));
                }
                LanInputWorkerEvent::Expired { session_id: _ } => {
                    let status = self.lan_input.status();
                    self.broadcast_event_json(&json!({
                        "event": "lan_input_state",
                        "state": status,
                    }));
                }
                LanInputWorkerEvent::Delta {
                    session_id,
                    bs,
                    text,
                    sensitive,
                } => {
                    self.broadcast_event_json(&json!({
                        "event": "lan_input_action",
                        "sessionId": session_id,
                        "kind": "delta",
                        "bs": bs,
                        "text": text,
                        "sensitive": sensitive,
                        "committedViaIbus": false,
                    }));
                }
                LanInputWorkerEvent::Key {
                    session_id,
                    key,
                    count,
                } => {
                    self.broadcast_event_json(&json!({
                        "event": "lan_input_action",
                        "sessionId": session_id,
                        "kind": "key",
                        "key": key,
                        "count": count,
                    }));
                }
                LanInputWorkerEvent::ConfigUpdated { session_id } => {
                    self.voice.on_reload_state(&self.paths);
                    self.broadcast_event_json(&json!({
                        "event": "lan_config_updated",
                        "sessionId": session_id,
                    }));
                }
            }
        }
    }

    fn broadcast_trigger_transitions(&mut self, transitions: &[(&'static str, bool)]) {
        if transitions.is_empty() || self.subscribers.is_empty() {
            return;
        }
        for &(side, is_down) in transitions {
            let line = format!(
                "{}\n",
                json!({
                    "event": "soft_trigger",
                    "side": side,
                    "isDown": is_down,
                })
            );
            let bytes = line.as_bytes();
            self.subscribers.retain_mut(|stream| stream.write_all(bytes).is_ok());
        }
    }

    fn active_pinyin_idx(&self) -> Option<usize> {
        if let FocusedKind::Pinyin(fid) = self.focused
            && let Some(pos) = self.pinyin_engines.iter().position(|e| e.id == fid)
        {
            return Some(pos);
        }
        if self.pinyin_engines.is_empty() {
            None
        } else {
            Some(self.pinyin_engines.len() - 1)
        }
    }

    fn active_english_idx(&self) -> Option<usize> {
        if let FocusedKind::English(fid) = self.focused
            && let Some(pos) = self.english_engines.iter().position(|e| e.id == fid)
        {
            return Some(pos);
        }
        if self.english_engines.is_empty() {
            None
        } else {
            Some(self.english_engines.len() - 1)
        }
    }

    fn parse_engine_id(path: &str) -> Option<u32> {
        path.strip_prefix("/org/freedesktop/IBus/Engine/")
            .and_then(|s| s.parse::<u32>().ok())
    }

    fn handle_dbus_message(&mut self, msg: Message) {
        match msg.msg_type() {
            MessageType::Signal => {
                let iface = msg.interface().map(|s| s.to_string()).unwrap_or_default();
                let member = msg.member().map(|s| s.to_string()).unwrap_or_default();
                if iface == IBUS_CONFIG_IFACE && member == "ValueChanged" {
                    let items = msg.get_items();
                    if items.len() >= 2
                        && let (Some(sec), Some(name)) = (items[0].inner::<&str>().ok(), items[1].inner::<&str>().ok())
                        && sec == "engine/pinyin"
                        && name == "InitSimplifiedChinese"
                    {
                        let paths_to_emit: Vec<(String, Vec<UiAction>)> = self
                            .pinyin_engines
                            .iter_mut()
                            .map(|eng| {
                                let mut acts = Vec::new();
                                eng.reset_to_simplified_default(self.rime.as_ref(), &mut acts);
                                (eng.path.clone(), acts)
                            })
                            .collect();
                        for (ep, acts) in paths_to_emit {
                            self.emit_ui_actions(&ep, &acts);
                        }
                    }
                }
            }
            MessageType::MethodCall => {
                let path = msg.path().map(|p| p.to_string()).unwrap_or_default();
                let iface = msg.interface().map(|s| s.to_string()).unwrap_or_default();
                let member = msg.member().map(|s| s.to_string()).unwrap_or_default();

                if iface == "org.freedesktop.DBus.Introspectable" && member == "Introspect" {
                    let xml = if path == IBUS_FACTORY_PATH {
                        FACTORY_INTROSPECT_XML
                    } else {
                        ENGINE_INTROSPECT_XML
                    };
                    let mut rep = Message::new_method_return(&msg).unwrap();
                    rep.append_items(&[MessageItem::Str(xml.into())]);
                    if let Some(c) = self.dbus_chan.as_ref() {
                        let _ = c.send(rep);
                        c.flush();
                    }
                    return;
                }

                if path == IBUS_FACTORY_PATH && iface == IBUS_FACTORY_IFACE && member == "CreateEngine" {
                    let eng_name: String = msg.read1().unwrap_or_default();
                    let id = self.next_engine_id;
                    self.next_engine_id += 1;
                    let obj_path = format!("/org/freedesktop/IBus/Engine/{id}");
                    let st = load_state(&self.paths);
                    let epoch = st.get("reloadEpoch").and_then(Value::as_i64).unwrap_or(0);
                    let sc = st
                        .get("activeSchema")
                        .and_then(Value::as_str)
                        .unwrap_or(&self.active_schema);

                    if eng_name == "xkb:us::eng" || eng_name.contains("eng") {
                        self.english_engines.push(EnglishEngineInstance::new(id, obj_path.clone()));
                    } else {
                        let mut inst = PinyinEngineInstance::new(id, obj_path.clone(), sc, epoch);
                        let mut acts = Vec::new();
                        inst.sync_state_if_changed(&self.paths, &mut self.rime, &mut self.probe_sid, &mut acts);
                        self.pinyin_engines.push(inst);
                    }

                    let mut rep = Message::new_method_return(&msg).unwrap();
                    rep.append_items(&[MessageItem::ObjectPath(DbusPath::from(obj_path))]);
                    if let Some(c) = self.dbus_chan.as_ref() {
                        let _ = c.send(rep);
                        c.flush();
                    }
                    return;
                }

                if path == IBUS_FACTORY_PATH && iface == IBUS_SERVICE_IFACE && member == "Destroy" {
                    if let Some(c) = self.dbus_chan.as_ref() {
                        let _ = c.send(Message::new_method_return(&msg).unwrap());
                        c.flush();
                    }
                    if self.ibus_mode {
                        self.should_quit = true;
                    }
                    return;
                }

                if let Some(eid) = Self::parse_engine_id(&path) {
                    self.handle_engine_method(eid, &path, &iface, &member, &msg);
                    return;
                }

                if let Some(rep) = default_reply(&msg)
                    && let Some(c) = self.dbus_chan.as_ref()
                {
                    let _ = c.send(rep);
                    c.flush();
                }
            }
            _ => {}
        }
    }

    fn handle_engine_method(&mut self, eid: u32, path: &str, iface: &str, member: &str, msg: &Message) {
        if iface == "org.freedesktop.DBus.Properties" {
            if member == "Set" {
                let items = msg.get_items();
                if items.len() >= 3
                    && let Ok("ContentType") = items[1].inner::<&str>()
                    && let Some((purpose, hints)) = extract_content_type_tuple(&items[2])
                {
                    if let Some(py) = self.pinyin_engines.iter_mut().find(|e| e.id == eid) {
                        py.on_set_content_type(purpose, hints);
                    } else if let Some(en) = self.english_engines.iter_mut().find(|e| e.id == eid) {
                        en.on_set_content_type(purpose, hints);
                    }
                }
                if let Some(c) = self.dbus_chan.as_ref() {
                    let _ = c.send(Message::new_method_return(msg).unwrap());
                    c.flush();
                }
                return;
            }
            if member == "Get" {
                let items = msg.get_items();
                let prop_name: Option<&str> = items.get(1).and_then(|i| i.inner::<&str>().ok());
                let mut rep = Message::new_method_return(msg).unwrap();
                let val = match prop_name {
                    Some("FocusId") | Some("ActiveSurroundingText") => {
                        MessageItem::Variant(Box::new(MessageItem::Struct(vec![MessageItem::Bool(false)])))
                    }
                    _ => MessageItem::Variant(Box::new(MessageItem::Bool(false))),
                };
                rep.append_items(&[val]);
                if let Some(c) = self.dbus_chan.as_ref() {
                    let _ = c.send(rep);
                    c.flush();
                }
                return;
            }
            if member == "GetAll" {
                let mut rep = Message::new_method_return(msg).unwrap();
                let dict = MessageItem::Array(
                    dbus::arg::messageitem::MessageItemArray::new(
                        Vec::new(),
                        dbus::strings::Signature::from("a{sv}"),
                    )
                    .unwrap(),
                );
                rep.append_items(&[dict]);
                if let Some(c) = self.dbus_chan.as_ref() {
                    let _ = c.send(rep);
                    c.flush();
                }
                return;
            }
        }

        if iface == IBUS_SERVICE_IFACE && member == "Destroy" {
            if let Some(pos) = self.pinyin_engines.iter().position(|e| e.id == eid) {
                let removed = self.pinyin_engines.remove(pos);
                if let Some(lib) = self.rime.as_ref()
                    && removed.session_id != 0
                {
                    lib.destroy_session(removed.session_id);
                }
                if self.focused == FocusedKind::Pinyin(eid) {
                    self.focused = FocusedKind::None;
                }
            } else if let Some(pos) = self.english_engines.iter().position(|e| e.id == eid) {
                self.english_engines.remove(pos);
                if self.focused == FocusedKind::English(eid) {
                    self.focused = FocusedKind::None;
                }
            }
            if let Some(c) = self.dbus_chan.as_ref() {
                let _ = c.send(Message::new_method_return(msg).unwrap());
                c.flush();
            }
            return;
        }

        if iface != IBUS_ENGINE_IFACE {
            if let Some(rep) = default_reply(msg)
                && let Some(c) = self.dbus_chan.as_ref()
            {
                let _ = c.send(rep);
                c.flush();
            }
            return;
        }

        let mut actions = Vec::new();
        let mut bool_reply: Option<bool> = None;

        if let Some(pos) = self.pinyin_engines.iter().position(|e| e.id == eid) {
            match member {
                "ProcessKeyEvent" => {
                    let (kv, kc, st): (u32, u32, u32) = msg.read3().unwrap_or((0, 0, 0));
                    let handled = self.pinyin_engines[pos].on_process_key_event(
                        &self.paths,
                        &self.recorder,
                        &mut self.rime,
                        &mut self.probe_sid,
                        kv,
                        kc,
                        st,
                        &mut actions,
                    );
                    bool_reply = Some(handled);
                }
                "Enable" => {
                    self.focused = FocusedKind::Pinyin(eid);
                    self.pinyin_engines[pos].on_enable(
                        &self.paths,
                        &mut self.rime,
                        &mut self.probe_sid,
                        &mut actions,
                    );
                }
                "FocusIn" | "FocusInId" => {
                    self.focused = FocusedKind::Pinyin(eid);
                    self.pinyin_engines[pos].on_focus_in(
                        &self.paths,
                        &mut self.rime,
                        &mut self.probe_sid,
                        &mut actions,
                    );
                }
                "Disable" => {
                    self.pinyin_engines[pos].on_disable(self.rime.as_ref(), &mut actions);
                }
                "FocusOut" | "FocusOutId" | "Reset" => {
                    self.pinyin_engines[pos].on_focus_out_or_reset(self.rime.as_ref(), &mut actions);
                }
                "PropertyActivate" => {
                    let (pname, _pstate): (String, u32) = msg.read2().unwrap_or_default();
                    self.pinyin_engines[pos].on_property_activate(
                        &self.paths,
                        &self.recorder,
                        self.rime.as_ref(),
                        &mut self.probe_sid,
                        &pname,
                        &mut actions,
                    );
                }
                "CandidateClicked" => {
                    let (idx, _btn, _st): (u32, u32, u32) = msg.read3().unwrap_or((0, 0, 0));
                    self.pinyin_engines[pos].on_candidate_clicked(
                        &self.paths,
                        &self.recorder,
                        self.rime.as_ref(),
                        &mut self.probe_sid,
                        idx,
                        &mut actions,
                    );
                }
                "PageUp" => {
                    self.pinyin_engines[pos].on_page_up(
                        &self.paths,
                        &self.recorder,
                        self.rime.as_ref(),
                        &mut self.probe_sid,
                        &mut actions,
                    );
                }
                "PageDown" => {
                    self.pinyin_engines[pos].on_page_down(
                        &self.paths,
                        &self.recorder,
                        self.rime.as_ref(),
                        &mut self.probe_sid,
                        &mut actions,
                    );
                }
                _ => {}
            }
        } else if let Some(pos) = self.english_engines.iter().position(|e| e.id == eid) {
            match member {
                "ProcessKeyEvent" => {
                    let (kv, kc, st): (u32, u32, u32) = msg.read3().unwrap_or((0, 0, 0));
                    let handled = self.english_engines[pos].on_process_key_event(
                        &self.paths,
                        &self.recorder,
                        kv,
                        kc,
                        st,
                        &mut actions,
                    );
                    bool_reply = Some(handled);
                }
                "Enable" => {
                    self.focused = FocusedKind::English(eid);
                    self.english_engines[pos].on_enable(&mut actions);
                }
                "FocusIn" | "FocusInId" => {
                    self.focused = FocusedKind::English(eid);
                    self.english_engines[pos].on_focus_in(&mut actions);
                }
                "Disable" => {
                    self.english_engines[pos].on_disable(&mut actions);
                }
                "FocusOut" | "FocusOutId" | "Reset" => {
                    self.english_engines[pos].on_focus_out_or_reset(&mut actions);
                }
                "CandidateClicked" => {
                    let (idx, _btn, _st): (u32, u32, u32) = msg.read3().unwrap_or((0, 0, 0));
                    self.english_engines[pos].on_candidate_clicked(
                        &self.paths,
                        &self.recorder,
                        idx,
                        &mut actions,
                    );
                }
                "PageUp" => {
                    self.english_engines[pos].on_page_up(&mut actions);
                }
                "PageDown" => {
                    self.english_engines[pos].on_page_down(&mut actions);
                }
                _ => {}
            }
        }

        // Emit UI signals BEFORE or right with method return just like libibus
        if !actions.is_empty() {
            self.emit_ui_actions(path, &actions);
        }
        let mut rep = Message::new_method_return(msg).unwrap();
        if let Some(b) = bool_reply {
            rep.append_items(&[MessageItem::Bool(b)]);
        }
        if let Some(c) = self.dbus_chan.as_ref() {
            let _ = c.send(rep);
            c.flush();
        }
    }

    pub fn handle_ipc_request(&mut self, req: &Value) -> Value {
        let action = req.get("action").and_then(Value::as_str).unwrap_or("");

        match action {
            "ping" => {
                // M-02: Pure in-memory handshake snapshot (0 disk reads, 0 state reloads, 0 dlopen)
                let focused_str = match self.focused {
                    FocusedKind::Pinyin(id) if self.pinyin_engines.iter().any(|e| e.id == id) => "pinyin",
                    FocusedKind::English(id) if self.english_engines.iter().any(|e| e.id == id) => "en",
                    _ => "none",
                };
                let py_idx = self.active_pinyin_idx();
                let py_enabled = py_idx
                    .map(|i| self.pinyin_engines[i].enabled_flag)
                    .unwrap_or(!self.pinyin_engines.is_empty());
                let schema = py_idx
                    .map(|i| self.pinyin_engines[i].schema_id.clone())
                    .unwrap_or_else(|| self.active_schema.clone());
                let enc = self.swipe.encoder_name_in_memory();
                let (bin_size, bin_fp) = current_binary_identity();
                json!({
                    "ok": true,
                    "backend": "rust",
                    "version": VERSION,
                    "protocolVersion": PROTOCOL_VERSION,
                    "binarySize": bin_size,
                    "buildFingerprint": bin_fp,
                    "ibusMode": self.ibus_mode,
                    "ibusConnected": self.dbus_chan.is_some(),
                    "enabled": py_enabled || !self.english_engines.is_empty(),
                    "schema": schema,
                    "focusedEngine": focused_str,
                    "hasFocusedEngine": focused_str != "none",
                    "englishEngineActive": !self.english_engines.is_empty(),
                    "encoder": enc,
                    "triggerOpen": self.trigger.is_open(),
                })
            }

            "decode_swipe" => {
                let Some(trace) = req.get("trace") else {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                };
                let Some(keys) = req.get("keys").and_then(Value::as_array) else {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                };
                if !trace.is_object() {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                }
                let mut req_lang = req
                    .get("language")
                    .and_then(Value::as_str)
                    .unwrap_or("auto")
                    .trim()
                    .to_ascii_lowercase();
                if req_lang == "zh" {
                    req_lang = "pinyin".into();
                }
                if req_lang == "auto" {
                    req_lang = match self.focused {
                        FocusedKind::Pinyin(_) => "pinyin".into(),
                        FocusedKind::English(_) => "en".into(),
                        FocusedKind::None => {
                            if self.active_pinyin_idx().is_some() {
                                "pinyin".into()
                            } else {
                                "en".into()
                            }
                        }
                    };
                }

                if req_lang == "pinyin" {
                    let Some(py_idx) = self.active_pinyin_idx() else {
                        return json!({"ok": false, "language": "pinyin", "candidates": [], "error": "IBus Rime engine is not active"});
                    };
                    let mut sync_acts = Vec::new();
                    self.pinyin_engines[py_idx].sync_state_if_changed(
                        &self.paths,
                        &mut self.rime,
                        &mut self.probe_sid,
                        &mut sync_acts,
                    );
                    if !sync_acts.is_empty() {
                        let ep = self.pinyin_engines[py_idx].path.clone();
                        self.emit_ui_actions(&ep, &sync_acts);
                    }
                    if !self.pinyin_engines[py_idx].enabled_flag || self.rime.is_none() {
                        return json!({"ok": false, "language": "pinyin", "candidates": [], "error": "IBus Rime engine is disabled"});
                    }

                    let (py_paths, en_cands) =
                        self.swipe.decode_pinyin_and_bilingual(&self.paths, trace, keys, 6, 5);
                    let path_strs: Vec<String> = py_paths.iter().map(|p| p.text.clone()).collect();

                    let _ = self.pinyin_engines[py_idx]
                        .ensure_session(self.rime.as_ref().unwrap(), &mut self.probe_sid);
                    let reranked = if !py_paths.is_empty() && self.probe_sid != 0 {
                        let swipe_ref = &self.swipe;
                        let cur_schema = &self.pinyin_engines[py_idx].schema_id;
                        rerank_pinyin_paths_with_rime(
                            self.rime.as_ref().unwrap(),
                            self.probe_sid,
                            cur_schema,
                            &py_paths,
                            |sk| swipe_ref.is_known_phrase(sk),
                        )
                    } else {
                        None
                    };
                    let fused = merge_bilingual_pinyin_candidates(reranked, &py_paths, &en_cands);
                    let sensitive = self.pinyin_engines[py_idx].sensitive_context;

                    let Some(fused) = fused else {
                        self.recorder.record_swipe_trace(
                            &self.paths,
                            "pinyin",
                            trace,
                            keys,
                            &[],
                            "",
                            &path_strs,
                            sensitive,
                            None,
                            None,
                            None,
                            Some("unmatched".into()),
                        );
                        return json!({"ok": false, "language": "pinyin", "candidates": [], "error": "No valid Pinyin or English swipe match"});
                    };

                    let mut ui_acts = Vec::new();
                    let shown = self.pinyin_engines[py_idx].apply_pinyin_swipe(
                        &self.paths,
                        &self.recorder,
                        self.rime.as_ref().unwrap(),
                        &mut self.probe_sid,
                        &fused,
                        &mut ui_acts,
                    );
                    let ep = self.pinyin_engines[py_idx].path.clone();
                    self.emit_ui_actions(&ep, &ui_acts);

                    let rec_cands = if !fused.candidates.is_empty() {
                        &fused.candidates
                    } else {
                        &shown
                    };
                    let tid = self.recorder.record_swipe_trace(
                        &self.paths,
                        "pinyin",
                        trace,
                        keys,
                        rec_cands,
                        &fused.best_pinyin,
                        &path_strs,
                        sensitive,
                        None,
                        None,
                        None,
                        None,
                    );
                    self.pinyin_engines[py_idx].attach_recorded_trace(
                        tid,
                        fused.word_skeletons,
                        &fused.best_pinyin,
                    );
                    return json!({
                        "ok": true,
                        "language": "pinyin",
                        "committed": false,
                        "pinyin": fused.best_pinyin,
                        "paths": path_strs,
                        "candidates": shown,
                    });
                }

                if req_lang == "en" {
                    if !self.swipe.sync_english_bundle(&self.paths) {
                        return json!({"ok": false, "language": "en", "candidates": [], "error": "English swipe lexicon is not enabled"});
                    }
                    let en_cands = self.swipe.decode_english_only(&self.paths, trace, keys, 12);
                    let en_idx = self.active_english_idx();
                    let sensitive = en_idx.map(|i| self.english_engines[i].sensitive_context).unwrap_or(false);

                    if en_cands.is_empty() {
                        self.recorder.record_swipe_trace(
                            &self.paths,
                            "en",
                            trace,
                            keys,
                            &[],
                            "",
                            &[],
                            sensitive,
                            None,
                            None,
                            None,
                            Some("unmatched".into()),
                        );
                        return json!({"ok": false, "language": "en", "candidates": [], "error": "No matching English swipe word"});
                    }
                    let words: Vec<String> = en_cands.into_iter().map(|c| c.text).collect();
                    let mut handled_by_ibus = false;
                    let mut pending_word = words[0].clone();
                    if let Some(idx) = en_idx {
                        let mut ui_acts = Vec::new();
                        pending_word = self.english_engines[idx].apply_english_swipe(
                            &self.paths,
                            &self.recorder,
                            &words,
                            &mut ui_acts,
                        );
                        handled_by_ibus = !pending_word.is_empty();
                        let ep = self.english_engines[idx].path.clone();
                        self.emit_ui_actions(&ep, &ui_acts);
                    }
                    let tid = self.recorder.record_swipe_trace(
                        &self.paths,
                        "en",
                        trace,
                        keys,
                        &words,
                        "",
                        &[],
                        sensitive,
                        if handled_by_ibus { None } else { Some(words[0].clone()) },
                        if handled_by_ibus { None } else { Some(words[0].to_ascii_lowercase()) },
                        if handled_by_ibus { None } else { Some(0) },
                        if handled_by_ibus { None } else { Some("ipc_unstaged".into()) },
                    );
                    if handled_by_ibus
                        && let Some(idx) = en_idx
                    {
                        self.english_engines[idx].attach_recorded_trace(tid);
                    }
                    return json!({
                        "ok": true,
                        "language": "en",
                        "committed": handled_by_ibus,
                        "staged": handled_by_ibus,
                        "word": pending_word,
                        "candidates": words,
                    });
                }

                json!({"ok": false, "candidates": [], "error": format!("Unsupported swipe language: {req_lang}")})
            }

            "preview_swipe" => {
                let Some(trace) = req.get("trace") else {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                };
                let Some(keys) = req.get("keys").and_then(Value::as_array) else {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                };
                if !trace.is_object() {
                    return json!({"ok": false, "candidates": [], "error": "Invalid swipe trace payload"});
                }
                let mut req_lang = req
                    .get("language")
                    .and_then(Value::as_str)
                    .unwrap_or("pinyin")
                    .trim()
                    .to_ascii_lowercase();
                if req_lang == "zh" {
                    req_lang = "pinyin".into();
                }
                if req_lang == "auto" {
                    req_lang = if self.ensure_rime_ready() { "pinyin".into() } else { "en".into() };
                }

                if req_lang == "pinyin" {
                    let has_rime = self.ensure_rime_ready();
                    let override_schema = req
                        .get("schema")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && s.len() <= 64);
                    let eff_schema: String = override_schema
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| self.active_schema.clone());
                    let switched_probe = if has_rime
                        && self.probe_sid != 0
                        && eff_schema != self.active_schema
                        && let Some(lib) = self.rime.as_ref()
                    {
                        lib.select_schema(self.probe_sid, &eff_schema)
                    } else {
                        false
                    };
                    let (py_paths, en_cands) = self.swipe.decode_pinyin_and_bilingual_with_schema(
                        &self.paths,
                        trace,
                        keys,
                        6,
                        5,
                        override_schema,
                    );
                    let path_strs: Vec<String> = py_paths.iter().map(|p| p.text.clone()).collect();
                    let reranked = if has_rime && !py_paths.is_empty() && self.probe_sid != 0 {
                        let swipe_ref = &self.swipe;
                        rerank_pinyin_paths_with_rime(
                            self.rime.as_ref().unwrap(),
                            self.probe_sid,
                            &eff_schema,
                            &py_paths,
                            |sk| swipe_ref.is_known_phrase(sk),
                        )
                    } else {
                        None
                    };
                    let Some(fused) = merge_bilingual_pinyin_candidates(reranked, &py_paths, &en_cands) else {
                        if switched_probe && let Some(lib) = self.rime.as_ref() {
                            lib.select_schema(self.probe_sid, &self.active_schema);
                        }
                        return json!({"ok": false, "language": "pinyin", "candidates": [], "error": "No valid Pinyin or English swipe match"});
                    };
                    let mut cands_out: Vec<String> = if !fused.candidates.is_empty() {
                        fused.candidates.iter().take(15).cloned().collect()
                    } else {
                        fused.override_page0.iter().take(15).cloned().collect()
                    };
                    if has_rime
                        && self.probe_sid != 0
                        && !fused.best_pinyin.is_empty()
                        && cands_out.len() < 5
                        && let Some(lib) = self.rime.as_ref()
                    {
                        lib.clear_composition(self.probe_sid);
                        let rime_input = crate::shuangpin::encode_skeleton_for_rime_schema(&fused.best_pinyin, &eff_schema);
                        lib.set_input(self.probe_sid, &rime_input);
                        let mut snap = lib.get_context_snapshot(self.probe_sid);
                        for _ in 0..3 {
                            for c in &snap.candidates {
                                if !c.text.is_empty() && !cands_out.contains(&c.text) {
                                    cands_out.push(c.text.clone());
                                    if cands_out.len() >= 15 {
                                        break;
                                    }
                                }
                            }
                            if snap.is_last_page
                                || cands_out.len() >= 15
                                || !lib.change_page(self.probe_sid, false)
                            {
                                break;
                            }
                            snap = lib.get_context_snapshot(self.probe_sid);
                        }
                        lib.clear_composition(self.probe_sid);
                    }
                    if switched_probe && let Some(lib) = self.rime.as_ref() {
                        lib.select_schema(self.probe_sid, &self.active_schema);
                    }
                    if cands_out.is_empty() {
                        return json!({"ok": false, "language": "pinyin", "candidates": [], "error": "No candidates"});
                    }
                    return json!({
                        "ok": true,
                        "language": "pinyin",
                        "committed": false,
                        "word": cands_out[0],
                        "pinyin": fused.best_pinyin,
                        "paths": path_strs,
                        "candidates": cands_out,
                    });
                }

                if req_lang == "en" {
                    if !self.swipe.sync_english_bundle(&self.paths) {
                        return json!({"ok": false, "language": "en", "candidates": [], "error": "English swipe lexicon is not enabled"});
                    }
                    let words: Vec<String> = self
                        .swipe
                        .decode_english_only(&self.paths, trace, keys, 12)
                        .into_iter()
                        .map(|c| c.text)
                        .collect();
                    if words.is_empty() {
                        return json!({"ok": false, "language": "en", "candidates": [], "error": "No matching English swipe word"});
                    }
                    return json!({
                        "ok": true,
                        "language": "en",
                        "committed": false,
                        "word": words[0],
                        "candidates": words,
                    });
                }
                json!({"ok": false, "candidates": [], "error": format!("Unsupported swipe language: {req_lang}")})
            }

            "preview_pinyin" => {
                let Some(pinyin) = req.get("pinyin").and_then(Value::as_str) else {
                    return json!({"ok": false, "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                };
                if pinyin.is_empty()
                    || pinyin.len() > 96
                    || !pinyin.bytes().all(|b| b.is_ascii_lowercase() || b == b'\'' || b == b';')
                {
                    return json!({"ok": false, "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                }
                let clean_py = pinyin.trim_matches('\'');
                if clean_py.is_empty() || !clean_py.bytes().any(|b| b.is_ascii_lowercase()) {
                    return json!({"ok": false, "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                }
                if !self.ensure_rime_ready() || self.probe_sid == 0 {
                    return json!({"ok": false, "preedit": "", "candidates": [], "error": "Rime probe unavailable"});
                }
                let trad = req.get("traditional").and_then(Value::as_bool).unwrap_or(false);
                let override_schema = req
                    .get("schema")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 64 && *s != self.active_schema);
                let lib = self.rime.as_ref().unwrap();
                if let Some(osc) = override_schema {
                    lib.select_schema(self.probe_sid, osc);
                }
                lib.clear_composition(self.probe_sid);
                lib.set_simplified(self.probe_sid, !trad);
                lib.set_input(self.probe_sid, clean_py);
                let mut snap = lib.get_context_snapshot(self.probe_sid);
                let out_preedit = snap.preedit.clone();
                let mut out_cands = Vec::new();
                for _ in 0..3 {
                    for c in &snap.candidates {
                        if !c.text.is_empty() && !out_cands.contains(&c.text) {
                            out_cands.push(c.text.clone());
                        }
                    }
                    if snap.is_last_page
                        || out_cands.len() >= 15
                        || !lib.change_page(self.probe_sid, false)
                    {
                        break;
                    }
                    snap = lib.get_context_snapshot(self.probe_sid);
                }
                lib.clear_composition(self.probe_sid);
                if trad {
                    lib.set_simplified(self.probe_sid, true);
                }
                if override_schema.is_some() {
                    lib.select_schema(self.probe_sid, &self.active_schema);
                    lib.set_simplified(self.probe_sid, true);
                }
                json!({
                    "ok": true,
                    "input": clean_py,
                    "preedit": out_preedit,
                    "candidates": out_cands,
                })
            }

            "set_pinyin" => {
                let Some(raw_py) = req.get("pinyin").and_then(Value::as_str) else {
                    return json!({"ok": false, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                };
                if raw_py.is_empty()
                    || raw_py.len() > 96
                    || !raw_py.bytes().all(|b| b.is_ascii_lowercase() || b == b'\'' || b == b';')
                {
                    return json!({"ok": false, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                }
                let pinyin = raw_py.trim_matches('\'');
                if pinyin.is_empty() || !pinyin.bytes().any(|b| b.is_ascii_lowercase()) {
                    return json!({"ok": false, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"});
                }
                let Some(py_idx) = self.active_pinyin_idx() else {
                    return json!({"ok": false, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"});
                };
                let mut acts = Vec::new();
                self.pinyin_engines[py_idx].sync_state_if_changed(
                    &self.paths,
                    &mut self.rime,
                    &mut self.probe_sid,
                    &mut acts,
                );
                if !self.pinyin_engines[py_idx].enabled_flag || self.rime.is_none() {
                    return json!({"ok": false, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"});
                }
                let lib = self.rime.as_ref().unwrap();
                let sid = self.pinyin_engines[py_idx].ensure_session(lib, &mut self.probe_sid);
                lib.clear_composition(sid);
                lib.set_input(sid, pinyin);
                self.pinyin_engines[py_idx].clear_swipe_flags();
                self.pinyin_engines[py_idx].last_input_was_swipe = true;
                self.pinyin_engines[py_idx].flush_commit_and_ui(
                    &self.paths,
                    &self.recorder,
                    lib,
                    sid,
                    &mut acts,
                );
                let ep = self.pinyin_engines[py_idx].path.clone();
                self.emit_ui_actions(&ep, &acts);
                let snap = lib.get_context_snapshot(sid);
                let cands: Vec<String> = snap.candidates.into_iter().map(|c| c.text).collect();
                json!({
                    "ok": true,
                    "via": "ipc",
                    "preedit": snap.preedit,
                    "candidates": cands,
                })
            }

            "commit_text" => {
                let Some(text) = req.get("text").and_then(Value::as_str) else {
                    return json!({"ok": false, "error": "Invalid text"});
                };
                if text.is_empty() || text.chars().count() > 2048 {
                    return json!({"ok": false, "error": "Invalid text"});
                }
                let target_py = match self.focused {
                    FocusedKind::Pinyin(id) => self.pinyin_engines.iter().position(|e| e.id == id),
                    FocusedKind::English(_) => None,
                    FocusedKind::None => self.active_pinyin_idx(),
                };
                if let Some(idx) = target_py {
                    let mut acts = Vec::new();
                    if let Some(lib) = self.rime.as_ref() {
                        let sid = self.pinyin_engines[idx].ensure_session(lib, &mut self.probe_sid);
                        lib.clear_composition(sid);
                    }
                    self.pinyin_engines[idx].clear_swipe_flags();
                    self.pinyin_engines[idx].last_swipe_committed_ascii = false;
                    crate::engine_state::hide_all_actions(&mut acts);
                    acts.push(UiAction::CommitText(text.to_string()));
                    let ep = self.pinyin_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                    return json!({"ok": true});
                }
                if let Some(idx) = self.active_english_idx() {
                    let mut acts = Vec::new();
                    self.english_engines[idx].session.reset();
                    crate::engine_state::hide_all_actions(&mut acts);
                    acts.push(UiAction::CommitText(text.to_string()));
                    let ep = self.english_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                    return json!({"ok": true});
                }
                json!({"ok": false, "error": "No Keyboard Buddy IBus engine is active"})
            }

            "clear_composition" => {
                if let Some(idx) = self.active_pinyin_idx() {
                    let mut acts = Vec::new();
                    if let Some(lib) = self.rime.as_ref()
                        && self.pinyin_engines[idx].session_id != 0
                    {
                        lib.clear_composition(self.pinyin_engines[idx].session_id);
                    }
                    self.pinyin_engines[idx].clear_trace_tracking();
                    self.pinyin_engines[idx].clear_swipe_flags();
                    crate::engine_state::hide_all_actions(&mut acts);
                    let ep = self.pinyin_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                }
                if let Some(idx) = self.active_english_idx() {
                    let mut acts = Vec::new();
                    self.english_engines[idx].clear_trace_tracking();
                    self.english_engines[idx].session.reset();
                    crate::engine_state::hide_all_actions(&mut acts);
                    let ep = self.english_engines[idx].path.clone();
                    self.emit_ui_actions(&ep, &acts);
                }
                json!({"ok": true})
            }

            "clear_trace_state" => {
                for e in &mut self.pinyin_engines {
                    e.clear_trace_tracking();
                }
                for e in &mut self.english_engines {
                    e.clear_trace_tracking();
                }
                json!({"ok": true})
            }

            "flush_traces" | "get_trace_stats" => {
                self.recorder.flush();
                let st = get_trace_recording_stats(&self.paths);
                json!({
                    "ok": true,
                    "recordCount": st.record_count,
                    "acceptedCount": st.accepted_count,
                    "bytes": st.bytes,
                    "filePath": st.file_path,
                    "maxRecords": st.max_records,
                    "maxBytes": st.max_bytes,
                })
            }

            "clear_traces" => {
                self.recorder.flush();
                clear_recorded_traces(&self.paths);
                for e in &mut self.pinyin_engines {
                    e.clear_trace_tracking();
                }
                for e in &mut self.english_engines {
                    e.clear_trace_tracking();
                }
                json!({"ok": true})
            }

            "voice_start" => {
                let ibus_sens = match self.focused {
                    FocusedKind::Pinyin(id) => self
                        .pinyin_engines
                        .iter()
                        .find(|e| e.id == id)
                        .map(|e| (e.sensitive_context, e.content_purpose))
                        .unwrap_or((false, 0)),
                    FocusedKind::English(id) => self
                        .english_engines
                        .iter()
                        .find(|e| e.id == id)
                        .map(|e| (e.sensitive_context, e.content_purpose))
                        .unwrap_or((false, 0)),
                    FocusedKind::None => (false, 0),
                };
                let is_stage = req
                    .get("source")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.starts_with("stage_"));
                let req_sens = req.get("sensitive").and_then(Value::as_bool).unwrap_or(false);
                let sensitive = if is_stage { req_sens } else { req_sens || ibus_sens.0 };
                let wire_ctx = VoiceInputContext::from_wire(
                    req.get("inputContext")
                        .or_else(|| req.get("input_context"))
                        .and_then(Value::as_str),
                );
                let eff_ctx = if !is_stage && wire_ctx == VoiceInputContext::Prose && ibus_sens.1 != 0 {
                    VoiceInputContext::from_ibus_purpose(ibus_sens.1)
                } else {
                    wire_ctx
                };
                let synth = req
                    .get("syntheticPcm")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(|v| v.as_i64().map(|n| n as i16)).collect::<Vec<i16>>());
                self.voice
                    .start_session_for_source(&self.paths, sensitive, eff_ctx, synth, is_stage)
            }

            "voice_stop" => self.voice.stop_session(),

            "voice_cancel" => {
                let sid = self.voice.current_session_id;
                let stage_only = self.voice.is_stage_session(sid);
                let res = self.voice.cancel_session();
                self.broadcast_event_json(&json!({
                    "event": "voice_state",
                    "phase": "idle",
                    "sessionId": sid,
                    "stageOnly": stage_only,
                }));
                res
            }

            "voice_status" => json!({
                "ok": true,
                "phase": self.voice.phase,
                "sessionId": self.voice.current_session_id,
            }),

            "voice_trace_stats" => get_dev_voice_recording_stats(&self.paths),

            "clear_voice_traces" => clear_dev_voice_recordings(&self.paths),

            "voice_test" => {
                let ov = req.get("override").and_then(Value::as_object);
                let cfg = ResolvedVoiceConfig::load(&self.paths, ov);
                if cfg.mode == "local" {
                    let paths_clone = self.paths.clone();
                    let para_slot = self.voice.para_prewarm_handle();
                    let mut stream_cb = |snap: Value| {
                        self.broadcast_event_json(&json!({
                            "event": "voice_state",
                            "phase": "idle",
                            "sessionId": 0,
                            "stageOnly": true,
                            "telemetryOnly": true,
                            "offlinePipeline": snap,
                        }));
                    };
                    Self::run_offline_self_test_streaming(&paths_clone, &para_slot, &mut stream_cb)
                } else {
                    test_voice_endpoint_http(&cfg)
                }
            }

            "voice_models" => {
                let ov = req.get("override").and_then(Value::as_object);
                let cfg = ResolvedVoiceConfig::load(&self.paths, ov);
                test_voice_endpoint_http(&cfg)
            }

            "lan_input_start" => {
                let ttl = req.get("ttlSeconds").and_then(Value::as_u64).unwrap_or(600);
                let locale = req.get("locale").and_then(Value::as_str).unwrap_or("zh-cn");
                let local_only = req.get("bindLocalOnly").and_then(Value::as_bool).unwrap_or(false);
                let persist_bookmark = req
                    .get("persistBookmark")
                    .and_then(Value::as_bool)
                    .unwrap_or(!local_only);
                let preferred_port = req
                    .get("preferredPort")
                    .and_then(Value::as_u64)
                    .filter(|&p| (1024..=65535).contains(&p))
                    .map(|p| p as u16);
                let rotate_token = req.get("rotateToken").and_then(Value::as_bool).unwrap_or(false);
                let status = self.lan_input.start_with_options(
                    &self.paths,
                    local_only,
                    ttl,
                    locale,
                    persist_bookmark,
                    preferred_port,
                    rotate_token,
                );
                self.broadcast_event_json(&json!({
                    "event": "lan_input_state",
                    "state": status,
                }));
                status
            }

            "lan_input_stop" => {
                let status = self.lan_input.stop();
                self.broadcast_event_json(&json!({
                    "event": "lan_input_state",
                    "state": status,
                }));
                status
            }

            "lan_input_status" => self.lan_input.status(),

            "diag_share_start" => {
                let ttl = req.get("ttlSeconds").and_then(Value::as_u64).unwrap_or(600);
                let locale = req.get("locale").and_then(Value::as_str).unwrap_or("zh-cn");
                let local_only = req.get("bindLocalOnly").and_then(Value::as_bool).unwrap_or(false);
                let plugin_dir = req
                    .get("pluginDir")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| self.paths.home.join("homebrew/plugins/keyboard-buddy"));
                let fe = req
                    .get("frontendErrors")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let fe_probe = req.get("frontendProbe");
                let snap = self.capture_live_snapshot();
                self.diag_share.start_with_context(
                    &self.paths,
                    &plugin_dir,
                    fe,
                    fe_probe,
                    Some(&snap),
                    locale,
                    local_only,
                    ttl,
                )
            }

            "diag_share_stop" => {
                let target_sid = req.get("sessionId").and_then(Value::as_u64);
                let target_tok = req.get("clientToken").and_then(Value::as_str);
                self.diag_share.stop_session(target_sid, target_tok)
            }

            "diag_share_status" => self.diag_share.status(),

            "updater_handoff_start" => {
                let zip_path = req.get("zipPath").and_then(Value::as_str).unwrap_or("");
                let asset_name = req.get("assetName").and_then(Value::as_str).unwrap_or("");
                let sha256 = req.get("sha256").and_then(Value::as_str).unwrap_or("");
                let version = req.get("version").and_then(Value::as_str).unwrap_or("");
                let size = req.get("size").and_then(Value::as_u64).unwrap_or(0);
                let source = req.get("source").and_then(Value::as_str).unwrap_or("");
                let local_zip_display = req.get("localZipDisplayPath").and_then(Value::as_str).unwrap_or("");
                let release_url = req.get("releaseUrl").and_then(Value::as_str).unwrap_or("");
                match start_loopback_handoff(Path::new(zip_path), asset_name, sha256) {
                    Ok((url, srv_handle)) => {
                        self.updater_handoff = Some(srv_handle);
                        json!({
                            "ok": true,
                            "url": url,
                            "name": "Keyboard Buddy",
                            "version": version,
                            "sha256": sha256,
                            "size": size,
                            "source": source,
                            "localZipDisplayPath": local_zip_display,
                            "releaseUrl": release_url,
                            "ttlSeconds": 180,
                        })
                    }
                    Err(e) => json!({"ok": false, "error": e}),
                }
            }

            "set_trigger_watch" => {
                let active = req.get("active").and_then(Value::as_bool).unwrap_or(false);
                let pct = req.get("thresholdPct").and_then(Value::as_i64).map(|v| v as i32);
                let lease = req.get("leaseSec").and_then(Value::as_f64).unwrap_or(18.0);
                let (transitions, is_open, eff_pct, dev) = self.trigger.set_watch(active, pct, lease);
                self.broadcast_trigger_transitions(&transitions);
                json!({
                    "ok": true,
                    "active": is_open,
                    "thresholdPct": eff_pct,
                    "device": dev,
                })
            }

            "reload_state" => {
                self.voice.on_reload_state(&self.paths);
                let st = load_state(&self.paths);
                if let Some(pct) = st
                    .get("appearance")
                    .and_then(Value::as_object)
                    .and_then(|a| a.get("trackpadTriggerSoftPullPct"))
                    .and_then(Value::as_i64)
                {
                    let tr = self.trigger.schmitt.set_threshold_pct(pct as i32);
                    self.broadcast_trigger_transitions(&tr);
                }
                for idx in 0..self.pinyin_engines.len() {
                    let mut acts = Vec::new();
                    self.pinyin_engines[idx].sync_state_if_changed(
                        &self.paths,
                        &mut self.rime,
                        &mut self.probe_sid,
                        &mut acts,
                    );
                    if !acts.is_empty() {
                        let ep = self.pinyin_engines[idx].path.clone();
                        self.emit_ui_actions(&ep, &acts);
                    }
                }
                let rime_wanted = st.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let swipe_wanted = st.get("swipeEnabled").and_then(Value::as_bool).unwrap_or(false);
                let en_bundle_wanted = swipe_wanted
                    && st
                        .get("enabledBundles")
                        .and_then(Value::as_array)
                        .map(|arr| arr.iter().any(|x| x.as_str() == Some("swipe-en-lexicon")))
                        .unwrap_or(false);
                let target_schema = st
                    .get("activeSchema")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("rime_ice")
                    .to_string();

                let has_librime = self.paths.librime_so().is_file();
                let has_build_yaml = self.paths.rime_user_dir().join("build/default.yaml").is_file();
                if !rime_wanted || !has_librime || !has_build_yaml {
                    self.rime = None;
                    self.probe_sid = 0;
                    self.active_schema.clear();
                    self.rime_state_stamp = None;
                }

                let rime_init_ok = if rime_wanted {
                    self.ensure_rime_ready()
                } else {
                    false
                };
                let mut live_engine_schemas: Vec<String> = Vec::new();
                let mut live_engines_ok = true;
                if rime_wanted
                    && let Some(lib) = self.rime.as_ref()
                {
                    for eng in &self.pinyin_engines {
                        if eng.enabled_flag {
                            if eng.session_id == 0 {
                                live_engines_ok = false;
                            } else {
                                let esc = lib.current_schema(eng.session_id);
                                if esc != target_schema {
                                    live_engines_ok = false;
                                }
                                live_engine_schemas.push(esc);
                            }
                        }
                    }
                }
                let rime_ready = rime_init_ok && live_engines_ok;
                let mandarin_synced = self.swipe.sync_mandarin(&self.paths);
                let en_bundle_ready = self.swipe.sync_english_bundle(&self.paths);
                let english_bilingual = self.swipe.sync_bilingual_english(&self.paths);
                let english_synced = en_bundle_ready || english_bilingual;

                let mut reload_errors: Vec<&'static str> = Vec::new();
                if rime_wanted && !rime_ready {
                    if !has_librime {
                        reload_errors.push("librime.so runtime is missing");
                    } else if !has_build_yaml {
                        reload_errors.push("Rime build/default.yaml is missing");
                    } else if !rime_init_ok {
                        reload_errors.push("Failed to open librime.so or initialize Rime session");
                    } else {
                        reload_errors.push("Live Rime engine schema failed to synchronize");
                    }
                }
                if rime_wanted && swipe_wanted && !mandarin_synced {
                    reload_errors.push("Failed to synchronize Mandarin swipe P-Trie");
                }
                if en_bundle_wanted && !en_bundle_ready {
                    reload_errors.push("Failed to load enabled English swipe lexicon bundle");
                }

                json!({
                    "ok": reload_errors.is_empty(),
                    "rimeWanted": rime_wanted,
                    "rimeReady": rime_ready,
                    "targetSchema": target_schema,
                    "activeSchema": self.active_schema,
                    "liveEngineSchemas": live_engine_schemas,
                    "mandarinSynced": mandarin_synced,
                    "englishWanted": en_bundle_wanted,
                    "englishBundleReady": en_bundle_ready,
                    "englishBundleSynced": en_bundle_ready,
                    "englishSynced": english_synced,
                    "ibusMode": self.ibus_mode,
                    "ibusConnected": self.dbus_chan.is_some(),
                    "error": reload_errors.join("; "),
                })
            }

            "yield_socket" | "shutdown" => {
                self.recorder.flush();
                self.should_quit = true;
                json!({"ok": true, "yielded": true, "backend": "rust"})
            }

            _ => json!({"ok": false, "error": format!("Unknown IPC action: {action}")}),
        }
    }

    fn handle_unix_client(&mut self, mut stream: UnixStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(1800)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(1800)));
        let Ok(cloned) = stream.try_clone() else { return };
        let mut reader = BufReader::new(cloned);
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let Ok(req) = serde_json::from_str::<Value>(line.trim()) else {
            let _ = stream.write_all(b"{\"ok\":false,\"error\":\"Malformed JSON\"}\n");
            return;
        };
        let action_name = req.get("action").and_then(Value::as_str).unwrap_or("");
        if action_name == "subscribe_events" {
            let _ = stream.set_read_timeout(None);
            let _ = stream.set_nonblocking(true);
            let (_, bin_fp) = current_binary_identity();
            let ack = format!(
                "{}\n",
                json!({
                    "ok": true,
                    "subscribed": true,
                    "version": VERSION,
                    "protocolVersion": PROTOCOL_VERSION,
                    "buildFingerprint": bin_fp,
                })
            );
            if stream.write_all(ack.as_bytes()).is_ok() {
                self.subscribers.push(stream);
            }
            return;
        }
        if action_name == "diag_share_start" {
            // B-01 / D3 / H-03: Allocate the monotonic share generation ticket SYNCHRONOUSLY at
            // IPC request reception time (preserving strict arrival ordering against subsequent
            // `diag_share_stop` or `diag_share_start` calls), snapshot in-memory state (< 5 us),
            // and move heavy collection + disk persistence onto a detached worker thread!
            let ttl = req.get("ttlSeconds").and_then(Value::as_u64).unwrap_or(600);
            let preserve_exp_ms = req.get("preserveExpiresAtMs").and_then(Value::as_u64);
            let client_tok = req.get("clientToken").and_then(Value::as_str).unwrap_or("");
            let locale_str = req
                .get("locale")
                .and_then(Value::as_str)
                .unwrap_or("zh-cn")
                .to_string();
            let local_only = req.get("bindLocalOnly").and_then(Value::as_bool).unwrap_or(false);
            let ticket = self.diag_share.begin_start_ticket_with(
                &locale_str,
                local_only,
                ttl,
                preserve_exp_ms,
                client_tok,
            );
            let snap = self.capture_live_snapshot();
            let paths_bg = self.paths.clone();
            let diag_mgr = Arc::clone(&self.diag_share);
            let req_bg = req;
            let _ = std::thread::spawn(move || {
                let plugin_dir = req_bg
                    .get("pluginDir")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| paths_bg.home.join("homebrew/plugins/keyboard-buddy"));
                let fe = req_bg
                    .get("frontendErrors")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let fe_probe = req_bg.get("frontendProbe");
                let resp = diag_mgr.finish_start_with_ticket(
                    ticket,
                    &paths_bg,
                    &plugin_dir,
                    fe,
                    fe_probe,
                    Some(&snap),
                );
                if let Ok(mut bytes) = serde_json::to_vec(&resp) {
                    bytes.push(b'\n');
                    let _ = stream.write_all(&bytes);
                }
            });
            return;
        }
        let resp = self.handle_ipc_request(&req);
        if let Ok(mut bytes) = serde_json::to_vec(&resp) {
            bytes.push(b'\n');
            let _ = stream.write_all(&bytes);
        }
    }

    pub fn bind_ipc_socket(sock_path: &Path, take_over_existing: bool) -> std::io::Result<UnixListener> {
        use std::os::unix::fs::FileTypeExt as _;

        if let Some(parent) = sock_path.parent() {
            fs::create_dir_all(parent)?;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }

        for _attempt in 0..3 {
            let meta = match fs::symlink_metadata(sock_path) {
                Ok(m) => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e),
            };
            if !meta.file_type().is_socket() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AddrInUse,
                    "IPC path exists and is not a Unix domain socket",
                ));
            }
            let orig_id = (meta.dev(), meta.ino());
            let deadline = Instant::now() + Duration::from_millis(500);
            match crate::diagnostics::connect_unix_nonblocking_result(sock_path, deadline) {
                Ok(mut existing) => {
                    if !take_over_existing {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::AddrInUse,
                            "Active keyboard-buddy-core daemon already listening",
                        ));
                    }
                    // H-01: Verify positive `yield_socket` acknowledgment before takeover;
                    // NEVER blindly unlink an unknown or unresponsive live socket!
                    let reply_line = crate::diagnostics::unix_roundtrip_line_deadline(
                        &mut existing,
                        b"{\"action\":\"yield_socket\"}\n",
                        Instant::now() + Duration::from_millis(600),
                        4096,
                    )
                    .ok_or_else(|| {
                        std::io::Error::new(
                            std::io::ErrorKind::AddrInUse,
                            "Existing IPC listener timed out or dropped yield_socket",
                        )
                    })?;
                    drop(existing);
                    let parsed: Value = serde_json::from_str(reply_line.trim()).map_err(|_| {
                        std::io::Error::new(
                            std::io::ErrorKind::AddrInUse,
                            "Existing IPC listener returned non-JSON yield_socket reply",
                        )
                    })?;
                    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::AddrInUse,
                            "Existing IPC listener refused yield_socket",
                        ));
                    }

                    // Wait for the old process to actually close its listener (ENOENT or ECONNREFUSED on orig_id)
                    let wait_exit = Instant::now() + Duration::from_millis(900);
                    let mut released = false;
                    while Instant::now() < wait_exit {
                        match fs::symlink_metadata(sock_path) {
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                                released = true;
                                break;
                            }
                            Ok(cur_m) if (cur_m.dev(), cur_m.ino()) != orig_id => {
                                // Another newer process already bound a fresh socket inode
                                break;
                            }
                            Ok(_) => match UnixStream::connect(sock_path) {
                                Err(ce) if ce.kind() == std::io::ErrorKind::ConnectionRefused => {
                                    if let Ok(re_m) = fs::symlink_metadata(sock_path)
                                        && re_m.file_type().is_socket()
                                        && (re_m.dev(), re_m.ino()) == orig_id
                                    {
                                        let _ = fs::remove_file(sock_path);
                                    }
                                    released = true;
                                    break;
                                }
                                Err(ce) if ce.kind() == std::io::ErrorKind::NotFound => {
                                    released = true;
                                    break;
                                }
                                _ => std::thread::sleep(Duration::from_millis(15)),
                            },
                            Err(e) => return Err(e),
                        }
                    }
                    if released {
                        break;
                    }
                    // Check if inode changed (retry loop) vs same old process hung alive
                    if let Ok(cur_m) = fs::symlink_metadata(sock_path)
                        && (cur_m.dev(), cur_m.ino()) == orig_id
                    {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::AddrInUse,
                            "Existing daemon acknowledged yield_socket but did not release socket within timeout",
                        ));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    // Positively dead socket (`ECONNREFUSED`): remove ONLY if inode still matches `orig_id`!
                    if let Ok(re_m) = fs::symlink_metadata(sock_path)
                        && re_m.file_type().is_socket()
                        && (re_m.dev(), re_m.ino()) == orig_id
                    {
                        let _ = fs::remove_file(sock_path);
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::AddrInUse,
                        format!("Existing IPC socket is busy or unreachable ({e})"),
                    ));
                }
            }
        }

        let listener = UnixListener::bind(sock_path)?;
        fs::set_permissions(sock_path, fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        Ok(listener)
    }

    pub fn run_event_loop(&mut self, listener: UnixListener) {
        let sock_watch_path = self.paths.ibus_socket_file();
        let bound_ino = fs::metadata(&sock_watch_path)
            .map(|m| (m.dev(), m.ino()))
            .ok();
        // Pre-warm mmap PTrie & English lexicon once right after socket & D-Bus registration
        // (with pinyin-ptrie-v5.bin mmap cache this takes ~0.05 ms!)
        let _ = self.swipe.sync_mandarin(&self.paths);
        let _ = self.swipe.sync_bilingual_english(&self.paths);

        let listen_fd = listener.as_raw_fd();

        while !self.should_quit {
            if !self.ibus_mode
                && let Some((b_dev, b_ino)) = bound_ino
            {
                let cur_id = fs::metadata(&sock_watch_path)
                    .map(|m| (m.dev(), m.ino()))
                    .ok();
                if cur_id != Some((b_dev, b_ino)) {
                    break;
                }
            }
            // Drain any already-buffered D-Bus messages before sleeping in poll()
            if self.dbus_chan.is_some() {
                while let Some(msg) = self.dbus_chan.as_ref().and_then(|c| c.pop_message()) {
                    self.handle_dbus_message(msg);
                    if self.should_quit {
                        break;
                    }
                }
                if self.should_quit {
                    break;
                }
            }

            // Check Neptune trigger lease expiry
            let lease_transitions = self.trigger.check_lease();
            self.broadcast_trigger_transitions(&lease_transitions);

            let mut pfds: Vec<libc::pollfd> = Vec::with_capacity(4);
            pfds.push(libc::pollfd {
                fd: listen_fd,
                events: libc::POLLIN,
                revents: 0,
            });

            let dbus_idx = if let Some(chan) = self.dbus_chan.as_ref() {
                let w = chan.watch();
                if w.fd >= 0 {
                    let mut ev: libc::c_short = 0;
                    if w.read {
                        ev |= libc::POLLIN;
                    }
                    if w.write || chan.has_messages_to_send() {
                        ev |= libc::POLLOUT;
                    }
                    let idx = pfds.len();
                    pfds.push(libc::pollfd {
                        fd: w.fd,
                        events: ev,
                        revents: 0,
                    });
                    Some(idx)
                } else {
                    None
                }
            } else {
                None
            };

            let trig_idx = if let Some(tfd) = self.trigger.raw_fd() {
                let idx = pfds.len();
                pfds.push(libc::pollfd {
                    fd: tfd,
                    events: libc::POLLIN,
                    revents: 0,
                });
                Some(idx)
            } else {
                None
            };

            let voice_idx = if let Some(vfd) = self.voice.wake_fd() {
                let idx = pfds.len();
                pfds.push(libc::pollfd {
                    fd: vfd,
                    events: libc::POLLIN,
                    revents: 0,
                });
                Some(idx)
            } else {
                None
            };

            let lan_idx = if let Some(lfd) = self.lan_input.wake_fd() {
                let idx = pfds.len();
                pfds.push(libc::pollfd {
                    fd: lfd,
                    events: libc::POLLIN,
                    revents: 0,
                });
                Some(idx)
            } else {
                None
            };

            // When trigger lease is active, wake at least every 500ms to check lease timeout; otherwise 30s idle sleep (0% CPU!)
            let timeout_ms = if trig_idx.is_some() { 500 } else { 30_000 };
            let rc = unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, timeout_ms) };
            if rc < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }

            // 1. High-priority Neptune soft-trigger hidraw reads & Voice acoustic/transcription events
            if let Some(tidx) = trig_idx
                && (pfds[tidx].revents & (libc::POLLIN | libc::POLLERR | libc::POLLHUP)) != 0
            {
                let tr = self.trigger.on_readable();
                self.broadcast_trigger_transitions(&tr);
            }
            if let Some(vidx) = voice_idx
                && (pfds[vidx].revents & (libc::POLLIN | libc::POLLERR | libc::POLLHUP)) != 0
            {
                self.pump_voice_events();
            }
            if let Some(lidx) = lan_idx
                && (pfds[lidx].revents & (libc::POLLIN | libc::POLLERR | libc::POLLHUP)) != 0
            {
                self.pump_lan_input_events();
            }

            // 2. IBus D-Bus channel pump
            if let Some(didx) = dbus_idx
                && (pfds[didx].revents & (libc::POLLIN | libc::POLLOUT | libc::POLLERR | libc::POLLHUP)) != 0
            {
                let disconnected = self
                    .dbus_chan
                    .as_ref()
                    .map(|c| c.read_write(Some(Duration::ZERO)).is_err())
                    .unwrap_or(false);
                if disconnected {
                    self.dbus_chan = None;
                    if self.ibus_mode {
                        break;
                    }
                } else {
                    while let Some(msg) = self.dbus_chan.as_ref().and_then(|c| c.pop_message()) {
                        self.handle_dbus_message(msg);
                        if self.should_quit {
                            break;
                        }
                    }
                }
            }

            // 3. Unix socket control / RPC requests
            if (pfds[0].revents & libc::POLLIN) != 0 {
                while let Ok((stream, _)) = listener.accept() {
                    self.handle_unix_client(stream);
                    if self.should_quit {
                        break;
                    }
                }
            }
        }

        self.recorder.flush();
        drop(listener);
        if let Some(b_id) = bound_ino
            && fs::symlink_metadata(&sock_watch_path)
                .map(|m| (m.dev(), m.ino()))
                .ok()
                == Some(b_id)
        {
            let _ = fs::remove_file(&sock_watch_path);
        }
    }
}
